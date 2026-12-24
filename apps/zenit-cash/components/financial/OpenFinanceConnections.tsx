import React, { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import api from '@/lib/api';
import { getErrorMessage } from '@/lib/http-error';
import { OpenFinanceConnection, openFinanceConnectionsPath } from '@/lib/open-finance';

interface Props {
  connections: OpenFinanceConnection[];
  disabled: boolean;
  onEditing: (editing: boolean) => void;
  onChange: (connections: OpenFinanceConnection[]) => void;
}

type Editor = 'add' | OpenFinanceConnection;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function OpenFinanceConnections({ connections, disabled, onEditing, onChange }: Props) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [itemId, setItemId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const section = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (editor) {
      section.current?.querySelector<HTMLElement>(editor === 'add' ? 'input' : 'form button')?.focus();
    } else if (opener.current) {
      // After removal the original button is no longer mounted.
      const target = opener.current.isConnected ? opener.current : section.current?.querySelector('button');
      target?.focus();
      opener.current = null;
    }
  }, [editor]);

  function open(action: Editor, button: HTMLButtonElement) {
    opener.current = button;
    setMessage('');
    setEditor(action);
    onEditing(true);
  }

  function close() {
    setEditor(null);
    onEditing(false);
    setError('');
    setItemId('');
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!editor || pending || disabled) return;
    const adding = editor === 'add';
    if (adding && !uuid.test(itemId.trim())) {
      setError('Identificador inválido. Copie o itemId completo do banco em Acesso via API.');
      section.current?.querySelector('input')?.focus();
      return;
    }
    if (!adding && editor.linkedCount) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(true);
    setError('');
    try {
      if (adding) {
        const { data } = await api.post<OpenFinanceConnection>(openFinanceConnectionsPath, { itemId: itemId.trim() }, { signal });
        if (signal.aborted) return;
        const exists = connections.some(c => c.id === data.id);
        onChange(exists ? connections.map(c => c.id === data.id ? data : c) : [...connections, data]);
        setMessage(exists ? `${data.bankName} já está cadastrado.` : `Conexão de ${data.bankName} cadastrada. Escolha abaixo a conta do Cash para vincular.`);
      } else {
        await api.delete(`${openFinanceConnectionsPath}/${editor.id}`, { signal });
        if (signal.aborted) return;
        onChange(connections.filter(c => c.id !== editor.id));
        setMessage(`Conexão de ${editor.bankName} removida do Cash.`);
      }
      close();
    } catch (e) {
      if (!signal.aborted) setError(getErrorMessage(e, 'Não foi possível atualizar as conexões. Tente novamente.'));
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  return (
    <section ref={section} aria-label="Conexões do Passport" aria-busy={pending}
      className="space-y-3 border-t border-border px-4 py-4 text-sm sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Conexões do Passport</h3>
        <Button type="button" variant="outline" disabled={disabled || !!editor} onClick={e => open('add', e.currentTarget)}>
          <Plus size={15} aria-hidden /> Adicionar conexão
        </Button>
      </div>
      {connections.length === 0 && !editor && <p className="text-text-muted">
        Adicione uma conexão do Pluggy Passport para vincular suas contas correntes e poupanças em reais.
      </p>}
      {connections.length > 0 && <ul className="divide-y divide-border rounded-lg bg-elevated px-3">
        {connections.map(c => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 py-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 break-words font-medium">{c.bankName}</span>
              <span className="text-xs text-text-muted">{c.linkedCount} {c.linkedCount === 1 ? 'vínculo' : 'vínculos'}</span>
            </div>
            {c.linkedCount === 0 && <button type="button" disabled={disabled || !!editor} aria-label={`Remover conexão de ${c.bankName}`}
              className="rounded py-2 text-xs text-text-muted hover:text-tone-red focus-visible:outline-accent disabled:opacity-50"
              onClick={e => open(c, e.currentTarget)}>Remover</button>}
          </li>
        ))}
      </ul>}
      {editor && <form onSubmit={submit} autoComplete="off" className="space-y-3"
        onKeyDown={event => { if (event.key === 'Escape' && !pending) close(); }}>
        {editor === 'add' ? <>
          <p id="passport-instructions" className="text-text-muted">
            No <a className="text-accent underline" href="https://passport.pluggy.ai/acesso-api" target="_blank" rel="noopener noreferrer">Pluggy Passport</a>,
            abra <strong>Acesso via API</strong> e copie o <strong>itemId</strong> da conexão liberada.
            Cadastre cada conexão uma vez, mesmo que ela tenha várias contas. Nunca cole o Client Secret aqui.
          </p>
          <label className="block font-medium">
            itemId da conexão
            <input type="text" autoComplete="off" spellCheck={false} autoCapitalize="none" aria-describedby="passport-instructions"
              value={itemId} disabled={pending} onChange={e => { setItemId(e.target.value); setError(''); }}
              className="mt-1 block w-full min-w-0 max-w-md rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm font-normal text-text focus-visible:outline-accent" />
          </label>
          <p className="text-xs text-text-muted">O Cash verifica a conexão. Vincular contas e importar movimentos são etapas separadas.</p>
        </> : <p className="break-words">
          Remover a conexão de <strong>{editor.bankName}</strong> deste espaço? O histórico do Cash e a autorização no Passport serão mantidos.
        </p>}
        {error && <p role="alert" className="break-words text-tone-red">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>Cancelar</Button>
          <Button type="submit" variant={editor === 'add' ? 'accent' : 'danger'} disabled={disabled || pending || (editor === 'add' && !itemId.trim())}>
            {pending ? 'Aguarde…' : editor === 'add' ? 'Cadastrar conexão' : 'Confirmar remoção'}
          </Button>
        </div>
      </form>}
      {message && <p role="status" className="break-words text-text-muted">{message}</p>}
    </section>
  );
}
