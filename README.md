# Controle de Carteira

Painel dos pedidos abertos da Darnel, cruzando o ERP PeopleSoft com o WMS Körber One.
O setor de Carteira carrega as planilhas do dia e todos os usuários veem a mesma versão.

Site: https://maycowgrummt.github.io/controle-carteira/

## Planilhas usadas

- `Pedidos_Abertos_LOG` (aba Consulta1): uma linha por linha de pedido.
- `Clientes com agenda`: clientes que só recebem com data agendada (cita).

O app reconhece cada arquivo pelas colunas, então o nome do arquivo não importa.

## Regras da gestora

| Status | Quando se aplica |
|---|---|
| Agotado, não aceita parcial | Cliente com `SHIP_PARTIAL_FLAG = N` e pelo menos uma linha sem estoque. Todas as linhas do pedido aparecem. |
| Agotado | Linha sem estoque (disponível menos backorder abaixo de zero) ou com estoque disponível no WMS (`Qtde_Status_DISPO`) de 10 ou menos, em cliente que aceita parcial. O limite fica em `ESTOQUE_MINIMO` no js/app.js. |
| Paletizados | Sonda, Irmãos Boa, Cia Beal, Condor, SDB, Muffato, Angeloni e Koch. |
| Aguardando agendamento | Cliente da planilha de agenda que ainda está sem cita. |
| Agendado | Cliente da planilha de agenda que já tem cita. |
| Entrega data requerida | Canal INDÚSTRIA. |
| Fluxo normal | Nenhuma das regras acima. |

A ordem da tabela é a prioridade: o pedido fica com o primeiro status que se aplica e os demais aparecem como etiquetas.
O m³ por estado considera só as linhas com Status WMS = Publicado.
Linhas com menos de 1 kg por m³ são marcadas como volume suspeito (cadastro de volume errado no produto) e ficam fora da soma de m³, a não ser que a opção seja desmarcada nos filtros.

## Pedidos em análise

Aba que compara os pedidos com StatusWMS = Analise na PS × WMS e na planilha "Linhas Pedido" do BI, lado a lado, e guarda um retrato por dia para comparar com o dia anterior.

- Atraso na PS × WMS: `StatusEntrega_Transit = Atrasado` (compara data e hora).
- Atraso no BI: `Dta. Limite` até o dia, inclusive. Quem vence hoje aparece separado.
- O BI é um recorte filtrado da carteira (os filtros vêm escritos no topo do arquivo). Por isso costuma ter menos pedidos em análise que a PS × WMS.
- Motivo da análise pelo `StatusPS`: até 20 é comercial, 30 ou mais é logístico. Se as linhas do pedido tiverem status diferentes, vale o menor.
- Fila de estoque (informativa): o Qtde_Status_DISPO de cada produto é dividido entre todas as linhas abertas por DataEntrega, da mais antiga para a mais nova. A linha que fica sem estoque aparece como "sem estoque na fila". Não muda a regra de agotado.
- Motivo do atraso pela PS × WMS: agotado com ou sem parcial (Qtde_Status_DISPO − Backorder < 0 ou Qtde_Status_DISPO ≤ 10, e SHIP_PARTIAL_FLAG), retenção, agenda sem cita, indústria, paletizado e a anotação da Coluna1.

## Controle de estoque

Aba que cruza a planilha de estoque disponível do WMS (Item, Uom, Quantidade), carregada todo dia, com as linhas agotadas da carteira.
Cada dia fica em `estoque/{AAAA-MM-DD}`. O estoque é dividido na ordem da data de entrega (a mesma fila da carteira, todos os pedidos
com backorder consomem; 10 ou menos não conta) e cada pedido agotado fica como Pode cumprir, Cumpre em parte ou Sem estoque.
A planilha não tem data de produção: a "entrada" é o aumento de estoque de um item entre uma carga e a anterior.

## Clientes

Aba com o cadastro de clientes do PeopleSoft (consulta Enderecos e Notas Cli., .xls ou .xlsx). Linhas com "Inativo" são ignoradas. Cada linha da planilha é um endereço;
o sistema agrupa por cliente e junta os campos: endereço completo, DDD + telefone, CNPJ/CPF formatado.
A coluna MENSAGEM vira o quadro de particularidades ("PROSPECTO" vira etiqueta) e as colunas AGENDACOM a ENTQUA (SIM/-) viram etiquetas.
Fica em `clientes/atual` e `clientesCargas/{versao}/blocos/{i}`, compactado em gzip (~47 mil clientes: ~4 MB em 6 blocos). Cada navegador guarda uma cópia no IndexedDB e só baixa de novo quando muda a versão. Se a consulta vier cortada ("Conj Result Consulta muito grande"),
dá para carregar vários arquivos de uma vez e o sistema junta.
Clientes cadastrados à mão (botão Novo cliente) ficam em `clientesManuais/{codigo}`, não somem com uma carga nova e valem no lugar do mesmo código da planilha.
Edições de clientes da planilha (lápis no cartão) ficam no mesmo lugar com `raw.ajuste = true` e guardam só o que mudou ou foi acrescentado; valem por cima da planilha e sobrevivem às cargas novas.

## Lembretes no Teams

A cada 2 horas, em dias úteis das 8h às 18h, um cartão com os pedidos atrasados e em análise vai para um chat do Teams.
O site monta o cartão a cada carga das planilhas (`alertas/resumo`); o GitHub Actions (`.github/workflows/lembrete-teams.yml`)
roda `automacao/alerta_teams.py`, que lê o cartão e manda para o Workflow do Teams. Passo a passo em `docs/LEMBRETE-TEAMS.md`.

## Pastas

```
index.html          telas (login, painel, usuários)
manual.html         manual do usuário (botão Ajuda no topo)
css/estilo.css      visual no padrão Corporativo Darnel
js/config.js        dados do projeto Firebase e perfis
js/tema.js          aplica o tema claro/escuro antes de desenhar a página
js/firebase.js      carrega o Firebase e deixa as funções para os outros scripts
js/nuvem.js         envio e leitura da carteira no Firestore
js/app.js           leitura das planilhas, regras, filtros, tabelas e exportação
js/analise.js       aba Pedidos em análise (PS × WMS × BI e histórico diário)
js/clientes.js      aba Clientes (cadastro com particularidades)
js/estoque.js       aba Controle de estoque (estoque do WMS × pedidos agotados)
js/alertas.js       lembretes no Teams (cartão e configuração)
js/excel.js         formatação dos Excel exportados (cores, destaques, números)
js/auth.js          login, primeiro acesso e cadastro de usuários
lib/                SheetJS (leitura de Excel), xlsx-js-style (Excel com cores) e ícones Lucide
img/                logo e ícone da Darnel
firestore.rules     regras de segurança do banco (publicar no console do Firebase)
docs/               guia de configuração do Firebase
planilhas/          cópias locais das planilhas; não vão para o GitHub
pedidos análise/    exemplos da PS × WMS e do BI (Linhas Pedido); não vão para o GitHub
cadastro clientes/  planilha de cadastro de clientes; não vai para o GitHub
Controle Estoque/   planilha de estoque do WMS; não vai para o GitHub
```

O site é estático: não tem build nem servidor próprio. Para publicar uma alteração basta enviar para o GitHub (`git push`); o GitHub Pages atualiza o site em um ou dois minutos.

Planilhas (`.xlsx`, `.xls`, `.csv`) estão no `.gitignore` porque têm dados de clientes. O repositório é público.

## Perfis

Administrador faz tudo e cadastra usuários. Carteira carrega e exclui as planilhas. Consulta só visualiza.
A configuração do Firebase está em [docs/CONFIGURACAO-FIREBASE.md](docs/CONFIGURACAO-FIREBASE.md).

## Segurança

O código de um site roda no navegador de quem acessa, então qualquer pessoa pode abrir as ferramentas do navegador e ler o JavaScript. Não há segredo no código: a `apiKey` do Firebase só identifica o projeto. O que protege os dados é o login e o `firestore.rules`, que o servidor do Google aplica a cada leitura e gravação, venha do site ou do console do navegador.

- Sem login ativo ninguém lê nada. Consulta só lê; Carteira grava carteira, análise e cartão do Teams; só o Administrador mexe em usuários e na configuração dos lembretes.
- As regras validam o que é gravado: nomes de documento esperados (`carteira/atual`, `alertas/resumo`, dias `AAAA-MM-DD`), campos e tipos do cadastro de usuários, e o link do Teams só de `powerplatform.com` ou `logic.azure.com`. O administrador não altera o próprio cadastro (não se tranca fora sem querer).
- O link do Workflow do Teams fica em `config/alertasLink`, que só o Administrador e o robô leem. Quem tem esse link consegue postar no grupo.
- Todo texto que vem das planilhas passa por `esc()` antes de ir para a tela, para que uma célula com HTML não vire código.
- `index.html` e `manual.html` têm uma Content-Security-Policy: só rodam scripts do próprio site e do Firebase (gstatic), e só conversam com o Google e com o Teams. Não há script embutido no HTML.
- Senhas e o token do robô ficam nos segredos do GitHub (`ROBO_USUARIO`, `ROBO_SENHA`), nunca no código.
