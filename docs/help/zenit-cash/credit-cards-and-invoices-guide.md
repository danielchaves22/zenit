---
title: Cartões, compras e faturas
slug: /docs/help/zenit-cash/credit-cards-and-invoices
type: operations-guide
product: zenit-cash
audience: user
visibility: public
status: active
owner: product
last_reviewed: 2026-12-31
summary: Organize compras no cartão, parcelas, vencimentos e pagamentos sem duplicar despesas.
---

# Cartões, compras e faturas

## Configurar o cartão

Em **Cartões**, use **Novo Cartão** e confira o emissor, o limite e as datas de fechamento e vencimento solicitadas. Esses dados influenciam o acompanhamento das compras e faturas.

## Registrar uma compra

1. Escolha **Nova Compra no Cartão**.
2. Selecione o cartão e informe descrição, categoria, valor e data.
3. Se a compra for parcelada, revise a quantidade de parcelas e a distribuição apresentada.
4. Salve e confira em **Compras no Cartão** e nas faturas correspondentes.

Não registre a mesma compra também como despesa comum na conta bancária.

## Acompanhar e pagar a fatura

Abra as faturas do cartão para revisar compras, créditos, vencimentos e pagamentos. Ao registrar um pagamento, confira a conta de origem e os valores apresentados.

A compra representa o gasto; o pagamento da fatura representa a liquidação do compromisso com o cartão. As [consultas de gastos realizados](realized-expenses-guide.md) evitam somar esse pagamento novamente às compras.

## Créditos, estornos e conferência

Use o fluxo correspondente ao tipo de crédito ou estorno. Quando um estorno se refere a uma compra, mantenha o vínculo correto. Receitas comuns e créditos de cartão têm efeitos diferentes nas consultas.

Na conciliação de cartão, revise os itens importados e as associações sugeridas. Uma sugestão precisa ser conferida antes da confirmação; não aceite uma associação somente porque os valores coincidem.

### Reutilizar a descrição de um lançamento conciliado

Ao criar uma despesa, o Cash dá prioridade ao nome usado de forma consistente para o mesmo texto do banco. A busca inclui as contas e os cartões que você pode consultar no espaço atual, inclusive a fatura em andamento. Sem um padrão consistente, a última descrição confirmada ainda pode aparecer. Você pode editar a sugestão antes de importar.

Por exemplo, depois de importar `sem*Parar*Abastece` como **Sem Parar**, a próxima compra com o mesmo texto já pode abrir como **Sem Parar**, mesmo que tenha outro valor. A descrição original da fatura continua visível para conferência.

O Cash sugere a categoria separadamente, usando as escolhas e regras aplicáveis ao cartão. Quando há combinações de descrição e categoria em faturas anteriores desse cartão, você também pode selecionar uma delas.

Na visão **Detalhada**, as alternativas aparecem junto aos campos da nova despesa. Em **Lado a lado**, clique em **Revisar lançamento** para abrir esses mesmos campos. Em ambas as visões, você pode escolher outra sugestão ou editar a descrição e a categoria antes de importar. Se só a categoria variar entre as sugestões, basta escolher a categoria desejada.

O [histórico de contas e cartões](reconciliation-guide.md#como-o-historico-ajuda-na-conferencia) pode destacar uma compra da fatura atual, inclusive quando a data difere. O destaque ajuda a escolher entre lançamentos compatíveis e preserva a indicação de divergência. Verifique a data, o valor e a parcela antes de confirmar o vínculo.

### Vincular uma cobrança a uma fixa projetada

Se o valor de uma assinatura variar, selecione a fixa em **Selecionar contraparte na fatura do Zenit**. Por exemplo, se o Dropbox estava previsto em R$ 69,00 e o extrato trouxe R$ 68,76, clique em **Vincular e lançar R$ 68,76**. Se o fechamento já lançou a mensalidade, o botão será **Ajustar de R$ 69,00 para R$ 68,76 e vincular**. A confirmação atualiza aquela mesma despesa.

A fatura passa a mostrar uma única ocorrência do Dropbox. A previsão dos próximos meses continua em R$ 69,00. Em um item já vinculado, **Remover vínculo** devolve o item à lista de pendentes e preserva os lançamentos existentes. Se o vínculo antigo associava apenas a previsão e você deseja aplicar o valor do extrato, remova o vínculo, selecione a fixa e confirme o valor.

Em outra fatura do cartão, quando a descrição já vinculada aparecer com um valor diferente, o Cash pode sugerir a fixa daquele mês para você conferir. Se o banco mudar o texto da cobrança, você também pode selecionar a fixa manualmente.

## Conferir compras antes do fechamento

Na conciliação do cartão, use **Consultar Open Finance**, expanda **Sem fatura identificada** e marque as compras do período. Confira o mês e clique em **Iniciar provisória**. Use **Atualizar fatura** para acrescentar compras e, depois, para comparar com a fatura definitiva. Veja [como conciliar antes do fechamento](reconciliation-guide.md#conciliar-antes-do-fechamento).

## Conciliar a fatura do Nubank

Na conciliação do cartão Nubank, selecione a fatura que deseja conferir e use
**Selecionar CSV ou OFX do Nubank**. A tela identifica o formato do arquivo e mantém
o mesmo fluxo de revisão e confirmação dos lançamentos.

Use o arquivo da **fatura do cartão de crédito**. O extrato OFX da conta Nubank
pertence à conciliação de contas e não pode ser usado como fatura do cartão.

Confira compras, parcelas, IOF, juros e créditos antes de importar. Pagamentos de
fatura não são importados como novas despesas. O saldo informado no OFX não é
tratado como total das compras da fatura.

Para continuar uma conciliação em andamento, use **Atualizar fatura** e envie o
arquivo completo no mesmo formato. Confira as diferenças antes de confirmar.
Alternar entre CSV e OFX exige substituir a origem e refazer a revisão.
Veja [como atualizar preservando as decisões anteriores](reconciliation-guide.md#atualizar-uma-fatura-em-andamento).
