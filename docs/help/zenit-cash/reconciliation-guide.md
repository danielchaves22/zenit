---
title: Conferir contas com o extrato
slug: /docs/help/zenit-cash/reconciliation
type: operations-guide
product: zenit-cash
audience: user
visibility: public
status: active
owner: product
last_reviewed: 2026-12-31
summary: Use a conciliação para comparar extratos com os lançamentos do Cash e tratar diferenças.
---

# Conferir contas com o extrato

## Abrir a conciliação

Em **Contas**, escolha **Conciliar** na conta corrente ou poupança e selecione o mês. Confira a conta e o período antes de importar o arquivo.

## Open Finance para uso pessoal

Quando o acesso pessoal ao Pluggy Passport estiver configurado no seu espaço, abra **Contas** e expanda **Open Finance**. Em **Conexões do Passport**, confira os bancos cadastrados. Para adicionar outro, libere a conexão em **Acesso via API** no [Passport](https://passport.pluggy.ai/acesso-api), copie o `itemId` dela e use **Adicionar conexão** no Cash. Cadastre cada conexão uma única vez, mesmo que ela ofereça várias contas. Nunca cole o Client Secret no Cash.

Selecione **Vincular conta** na conta corrente ou poupança, confira a instituição e o final do número e confirme o vínculo. O Cash lista contas em reais do mesmo tipo. Cada conta bancária só pode ficar vinculada a uma conta do Cash e vice-versa. Uma conta já vinculada fica indisponível para nova seleção. Para trocar, desfaça o vínculo anterior. Para remover uma conexão do Cash, desvincule antes todas as suas contas.

**Consultar saldo** mostra o disponível informado pelo banco, o saldo do Cash no momento da consulta e a diferença (banco menos Cash). O Passport pode fornecer o último valor salvo. Confira a origem, o horário de atualização e eventuais bloqueios antes de investigar uma diferença. Se houver várias contas vinculadas, **Consultar todos os saldos** faz a conferência para cada uma. A consulta não ajusta os saldos.

Na conciliação da conta, escolha o mês e clique em **Buscar extrato via Open Finance**. A prévia exibe movimentos efetivados. Confira especialmente aqueles que coincidem em data e valor com dados já importados. Eles ficam desmarcados para revisão. Um movimento já identificado não pode ser importado novamente. Em um mês fechado, somente a prévia fica disponível.

Clique em **Importar selecionados** para enviar os itens à fila de conciliação. Pessoas com permissão para conciliar essa conta também poderão ver os movimentos importados. As suas credenciais do Passport permanecem privadas. Só uma ação sua pode criar ou liquidar um lançamento. A descrição do banco e a categoria externa, quando disponível, ficam separadas dos dados escolhidos por você. Ao criar um lançamento, revise e aplique individualmente as sugestões que fizerem sentido.

**Desvincular** interrompe as consultas pelo Cash e mantém a conciliação anterior. Para revogar o acesso do provedor, use o Passport e as opções de consentimento no seu banco.

### Cartões e faturas

Em **Cartões de crédito**, edite o cartão. Se quiser, escolha a **Conta financeira vinculada**. O Cash a sugere ao pagar a fatura e permite escolher outra no momento do pagamento. Uma conta pode pagar vários cartões.

Em **Conexão do banco emissor**, confira o banco sugerido ou escolha outra conexão do Passport. Clique em **Consultar cartões**, selecione o cartão pelo final do número e salve. Você pode fazer isso mesmo sem indicar uma conta pagadora. Cada cartão do Open Finance só pode estar vinculado a um cartão do Cash.

Na conciliação do cartão, clique em **Consultar Open Finance** e escolha a fatura pelo vencimento. Se o fechamento for em um mês e o vencimento no seguinte, a referência do Cash continua sendo o mês do fechamento. Confira o total do banco e a diferença para o Cash. Faturas já pagas no Cash ficam bloqueadas.

Revise cada correspondência, confirme compras existentes e escolha o que importar. Classifique créditos e estornos separadamente. Pagamentos de fatura são informativos. Ao importar uma parcela, o Cash registra apenas a parcela exibida.

Ao sugerir uma descrição para uma nova despesa de cartão, o Cash também sugere a categoria mais usada com essa descrição nas contas e cartões que você pode consultar no espaço. Se houver empate, prevalece a categoria do lançamento mais recente. Você pode alterar os dois campos antes de importar. Essa regra vale para faturas do Open Finance e de arquivos.

Quando uma despesa fixa já lançada tiver valor diferente do cobrado pelo banco, escolha **Vincular mantendo** para preservar o valor do Cash. O item passa para **OK** e a diferença aceita continua visível na conferência e no CSV. Use **Ajustar e vincular** para aplicar o valor da fatura àquela ocorrência. As duas opções mantêm o valor cadastrado para os próximos meses.

### Conciliar antes do fechamento

1. Clique em **Consultar Open Finance** e abra **Sem fatura identificada**. A lista reúne compras dos últimos 60 dias que o banco ainda não associou a uma fatura. Podem ser de meses diferentes.
2. Selecione as compras, confira a **Fatura no Cash** e clique em **Iniciar provisória**. Tanto aqui quanto em **Atualizar fatura**, use **Marcar tudo** para selecionar as compras disponíveis ou **Desmarcar tudo** para limpar a seleção. Compras em outra conciliação ficam de fora. Nenhuma compra é importada nessa etapa.
3. Vincule, importe ou ignore os itens individualmente. O **Total parcial** soma os itens escolhidos. Qualquer lançamento que você importar já passa a fazer parte do Cash.
4. Para incluir mais compras, use **Atualizar fatura**, mantenha **Continuar provisória** quando houver escolha, marque as novas compras e clique em **Comparar**. Confira a prévia antes de confirmar. Se uma compra deixar de aparecer na lista do banco, o Cash mantém a decisão e o valor no total parcial até a conferência definitiva.
5. Quando o banco informar a fatura, clique em **Atualizar fatura** e escolha a definitiva do vencimento correto. Clique em **Comparar**, revise as mudanças e confirme em **Usar fatura definitiva**. As decisões válidas para compras que continuam iguais são mantidas. Resolva as pendências para liberar **Concluir**.

Se o banco trocar o identificador da compra, confira a correspondência antes de transferir uma decisão. Quando houver opções parecidas, escolha o lançamento certo em **Lançamento da provisória**. Se for uma despesa diferente, use **É outra compra** para liberar a importação manual. Para uma despesa fixa alterada, confira novamente a ocorrência e o valor a manter.

Se uma compra entrar em outro mês, atualize primeiro a fatura de origem com a definitiva. Na fatura de destino, use **Transferir decisão** quando disponível. O Cash só reaproveita vínculos com lançamentos que já estejam na fatura de destino. A transferência não move despesas entre faturas nem altera os valores.

### Atualizar uma fatura em andamento

1. Abra a conciliação do cartão e confira o vencimento. Salve as decisões que deseja manter. As seleções e edições em rascunho são descartadas ao aplicar a atualização.
2. Clique em **Atualizar fatura**. O Open Finance consulta a mesma fatura do cartão. Se começou com um arquivo, selecione a versão completa e atualizada no mesmo formato.
3. Compare os totais, as decisões preservadas e as diferenças. **Cancelar** mantém a versão anterior. Se a prévia estiver correta, clique em **Confirmar atualização**.
4. Confira os itens novos, alterados ou ambíguos. Se uma compra saiu da fatura, o lançamento correspondente continua no Cash. Confira também os lançamentos existentes antes de importar para evitar duplicidade.

O Cash mantém os vínculos válidos, as diferenças aceitas e as decisões de ignorar quando identifica a mesma compra sem ambiguidade. A atualização não cria, altera nem exclui lançamentos financeiros. Se o banco mudar a fatura durante a conferência, consulte de novo.

Para atualizar uma conciliação concluída, use **Reabrir** primeiro. Faturas já liquidadas ficam bloqueadas. Use **Reiniciar** ou confirme a substituição de origem somente se quiser refazer a revisão.

## Nova conciliação durante a transição

Em **Contas**, o botão **Nova conciliação · Beta** abre a nova experiência. A opção
**Conciliar** continua abrindo a versão atual. Dentro das duas telas, é possível
alternar de versão mantendo a conta e o mês.

As versões compartilham extratos, lançamentos, vínculos, itens ignorados e histórico.
Não é necessário importar novamente. Uma confirmação ou um desfazimento feito em
uma versão aparece na outra ao atualizar. Reiniciar apaga a conciliação compartilhada
da conta e do mês, conforme o aviso apresentado; não cria uma sessão de teste isolada.

Na nova tela, escolha uma pendência na fila para comparar extrato e Cash lado a lado.
O filtro indica a próxima ação: conferir valor, data, liquidação, agrupamento ou
alternativas. Marcar caixas seleciona movimentos para um lote; clicar no movimento
apenas muda a comparação. Depois de confirmar, a fila avança para o próximo item.

**Buscar no Cash** abre uma busca no próprio painel, inicialmente pelo valor, com
descrição e período ajustáveis. Retire o valor para procurar valores diferentes ou
selecionar vários lançamentos. **Abrir para conferir ou corrigir** usa o formulário
financeiro existente e mantém um caminho de retorno à nova conciliação. Diferenças
de valor precisam ser resolvidas antes da confirmação do vínculo.

O diagnóstico compara o saldo final informado pelo extrato com o saldo do Cash
reconstituído para a mesma data, incluindo ajustes de saldo. Sem data/saldo no arquivo,
com saldos conflitantes ou acesso insuficiente, a comparação informa sua limitação.
Os totais sem vínculo abrangem o mês inteiro e não explicam sozinhos uma diferença de
saldo. Saldos iguais também não dispensam a conferência dos movimentos.

O parecer da IA é opcional e solicitado pelo usuário nos casos de confiabilidade
média baixa ou baixa. Ele não altera valores, confirma vínculos ou aumenta a
confiabilidade. A nova versão substituirá a atual após a validação da transição.

## Importar e comparar

1. Importe o extrato em um formato aceito pela tela, como OFX.
2. Confira os movimentos importados e eventuais avisos.
3. Revise as sugestões de correspondência com os lançamentos do Cash.
4. Associe movimentos que representam a mesma operação.
5. Trate os itens sem correspondência e ignore somente aqueles que realmente não devem participar da conciliação.

Evite criar uma nova transação quando o movimento já estiver registrado. Descrição, data, conta e valor ajudam a conferir a correspondência.

## Como o histórico ajuda na conferência

Ao sugerir um nome para uma despesa, o Cash consulta as contas e os cartões que você pode ver no espaço atual. Para cada descrição do banco, conta quantas vezes você ou outra pessoa confirmou cada nome no Cash. Cada despesa vinculada ou importada individualmente conta uma vez. Apenas ver uma sugestão ou marcar um item não conta como confirmação.

Um nome ganha prioridade quando foi confirmado pelo menos duas vezes e representa dois terços ou mais das escolhas para aquele texto. Por exemplo, se **Estacionamento Catuaí** foi usado em 6 de 7 conciliações de **Indigo**, o Cash mostra essa frequência e de onde vieram as confirmações. Diferenças de acentuação, maiúsculas e separadores comuns são aceitas. Números de lojas diferentes continuam distintos.

Na conta corrente, esse histórico pode mudar a ordem de despesas comparáveis. No cartão, pode destacar uma compra entre várias opções ou indicar uma compra com data diferente. Confira o valor, a data e o lançamento sugerido antes de vincular, inclusive na revisão em lote. O histórico não transfere despesas entre contas ou cartões.

Sem um padrão consistente, o Cash mantém as sugestões da rotina, que podem incluir a última descrição confirmada. Você pode editar o nome e a categoria antes de salvar.

## Concluir o período

Revise as pendências antes de usar **Concluir mês**. A tela exige que os movimentos do extrato sejam conciliados ou ignorados e que os lançamentos liquidados do mês estejam vinculados.

O histórico permite voltar aos períodos já trabalhados. Reiniciar a conciliação exige revisar o aviso e o impacto apresentado pela própria tela.

## Contas e cartões têm fluxos próprios

A conciliação bancária parte da conta e do extrato. Compras e faturas de cartão têm uma área própria de conferência. Use o fluxo correspondente para preservar os vínculos e evitar duplicidades.
