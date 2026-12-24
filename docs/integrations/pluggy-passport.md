---
title: Pluggy Passport no Zenit Cash
slug: /docs/integrations/pluggy-passport
type: setup-guide
audience: dev
visibility: internal
status: active
owner: engineering
last_reviewed: 2026-12-24
summary: Configuração do acesso pessoal de leitura ao Pluggy Passport para saldos e extratos bancários no Cash.
---

# Pluggy Passport no Zenit Cash

Este conector atende **um titular em um espaço do Cash por instalação do backend**. Use com contas próprias, em ambiente pessoal, conforme as [condições do Passport](https://www.pluggy.ai/passport). A oferta comercial a terceiros depende de outro contrato e da análise das respectivas obrigações.

## Configuração

1. Aplique as migrações `20261224100000_cash_open_finance` e `20261224113000_cash_open_finance_connections` no banco de destino autorizado. Na raiz do Zenit, use `npm --workspace backend run prisma:generate` e `npm --workspace backend run prisma:deploy` após conferir o destino e as migrações pendentes. Em testes locais siga o [guia de integração](../operations/testing/backend-local-integration-testing-guide.md).
2. No [Passport](https://passport.pluggy.ai/acesso-api), selecione cada conexão autorizada. Para cada uma com o estado **Disponível na API**, copie o `itemId` no botão correspondente. Confira o [guia de acesso pessoal](https://docs.pluggy.ai/pt/docs/guides/meu-pluggy-personal-use).
3. No Cash, selecione o espaço correto e abra **Meu perfil → Identificadores para integrações**. Use os dois IDs exibidos ali. Configure as quatro variáveis no ambiente privado do processo do backend ou em `backend/.env` local, ignorado pelo Git. Mantenha o segredo fora do frontend, de logs, de capturas de tela, de arquivos rastreados e de variáveis `NEXT_PUBLIC_*`.
4. Reinicie o backend. Em **Contas → Open Finance → Adicionar conexão**, cadastre cada `itemId` uma vez. O servidor consulta a conexão com as credenciais do titular e grava no banco apenas os dados de identificação da conexão que oferece contas elegíveis. Escolha a conta local e confirme a correspondente no Passport. Veja [como conciliar](../help/zenit-cash/reconciliation-guide.md).

| Variável | Valor |
| --- | --- |
| `PLUGGY_USER_ID` | ID numérico de User do titular no Cash |
| `PLUGGY_COMPANY_ID` | ID de Company do espaço autorizado na associação UserCompany |
| `PLUGGY_CLIENT_ID` | Client ID do acesso pessoal |
| `PLUGGY_CLIENT_SECRET` | Client Secret do mesmo acesso |

A relação UserCompany contém os dois IDs internos. Confira o titular e o espaço no ambiente escolhido. A ausência de configuração desabilita o painel. O backend valida o acesso ao aplicativo Cash, as permissões da conta e o vínculo com o titular. A listagem local de vínculos não chama a Pluggy. Outro titular precisaria de autorização própria. Ampliar o acesso a estas credenciais compartilharia os dados pessoais do titular.

## Conexões e contas

O Passport pessoal [não permite listar os itens do time por API](https://docs.pluggy.ai/pt/docs/get-started/faq). Uma conexão pode oferecer várias [contas](https://docs.pluggy.ai/pt/reference/account/accounts-list). A tabela `CashOpenFinanceConnection` separa as conexões por usuário e espaço. As restrições de unicidade de `CashOpenFinanceLink` garantem um único vínculo por conta do Cash e por ID de conta da Pluggy, inclusive em confirmações simultâneas.

A migração preserva as conexões que já têm vínculos. A versão atual ignora a antiga variável `PLUGGY_ITEM_IDS`. Cadastre na tela as conexões que só estavam nessa variável. Bancos novos usam as mesmas credenciais pessoais e dispensam novo deploy. Para remover uma conexão do Cash, desfaça antes seus vínculos. O histórico de conciliação permanece na conta.

## Limites e validação

- Contas correntes, poupanças e cartões de crédito em reais. A integração não efetua pagamentos, não inicia Pix e não agenda sincronizações. A atualização interna do Passport tem sua própria periodicidade.
- A migração `20261224120000_cash_open_finance_cards` habilita cartões. A conta pagadora opcional sugere uma conexão, mas a conciliação usa o vínculo exclusivo do cartão com uma conta `CREDIT/CREDIT_CARD`. Em `/bills`, o vencimento define a referência compatível. Apenas movimentos efetivados cujo `creditCardMetadata.billId` corresponda à fatura selecionada entram na sessão. Os demais sem identificação ficam separados para leitura.
- A sessão do Open Finance fica restrita ao titular no Cash. O servidor verifica a fatura de novo antes de importar e mantém uma chave de movimento única no lançamento criado. As sugestões são locais. O parecer externo de IA e as confirmações automáticas ficam desativados nessa origem.
- O [saldo em tempo real](https://docs.pluggy.ai/pt/docs/products/real-time-balance) depende do conector. O painel diferencia o saldo salvo pela Pluggy da resposta direta e informa o instante da consulta. O saldo atual não comprova um fechamento anterior. Para uma data passada, a referência depende do saldo da última transação do dia informado pelo provedor.
- A [consulta de transações](https://docs.pluggy.ai/pt/reference/transaction/transactions-list-by-cursor) traz até 5.000 movimentos efetivados por mês. A confirmação relê a origem e compara a seleção com a prévia. Se houver divergência, faça nova consulta. A prévia isolada não grava movimentos. Importar salva apenas os itens selecionados para conciliação e seus dados de origem.
- As decisões confirmadas de um movimento para um lançamento fornecem exemplos para sugestões locais. A categoria e o estabelecimento podem estar ausentes. A descrição de origem, a categoria externa, o estabelecimento e o tipo de operação são preservados quando disponíveis. A decisão vigente é obtida pelo vínculo com o lançamento do Cash. Desfazer a conciliação remove o exemplo. O parecer externo de IA da conciliação fica desativado para itens desta origem.
- Para o primeiro teste pessoal, escolha um mês já conferido por OFX. Compare datas, valores, duplicatas, descrições e saldo de referência na prévia antes de importar. Consulte um mês fechado sem reabri-lo. Se a autorização vencer, confira a renovação no Passport e revalide os IDs. Um vínculo com histórico de outra conta externa é bloqueado.
- Desvincular no Cash remove a associação e a última consulta de saldo. Os movimentos importados permanecem no histórico da conta. Revogue o acesso no Passport para interromper o uso das credenciais. Para desligar a integração no servidor, remova as variáveis e reinicie o backend.
