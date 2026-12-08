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
| Agotado | Linha sem estoque (disponível menos backorder abaixo de zero) em cliente que aceita parcial. |
| Paletizados | Sonda, Irmãos Boa, Cia Beal, Condor, SDB, Muffato, Angeloni e Koch. |
| Aguardando agendamento | Cliente da planilha de agenda que ainda está sem cita. |
| Agendado | Cliente da planilha de agenda que já tem cita. |
| Entrega data requerida | Canal INDÚSTRIA. |
| Fluxo normal | Nenhuma das regras acima. |

A ordem da tabela é a prioridade: o pedido fica com o primeiro status que se aplica e os demais aparecem como etiquetas.
O m³ por estado considera só as linhas com Status WMS = Publicado.
Linhas com menos de 1 kg por m³ são marcadas como volume suspeito (cadastro de volume errado no produto) e ficam fora da soma de m³, a não ser que a opção seja desmarcada nos filtros.

## Pastas

```
index.html          telas (login, painel, usuários)
manual.html         manual do usuário (botão Ajuda no topo)
css/estilo.css      visual no padrão Corporativo Darnel
js/config.js        dados do projeto Firebase e perfis
js/nuvem.js         envio e leitura da carteira no Firestore
js/app.js           leitura das planilhas, regras, filtros, tabelas e exportação
js/auth.js          login, primeiro acesso e cadastro de usuários
lib/                SheetJS (leitura de Excel) e ícones Lucide
img/                logo e ícone da Darnel
firestore.rules     regras de segurança do banco (publicar no console do Firebase)
docs/               guia de configuração do Firebase
planilhas/          cópias locais das planilhas; não vão para o GitHub
```

O site é estático: não tem build nem servidor próprio. Para publicar uma alteração basta enviar para o GitHub (`git push`); o GitHub Pages atualiza o site em um ou dois minutos.

Planilhas (`.xlsx`, `.xls`, `.csv`) estão no `.gitignore` porque têm dados de clientes. O repositório é público.

## Perfis

Administrador faz tudo e cadastra usuários. Carteira carrega e exclui as planilhas. Consulta só visualiza.
A configuração do Firebase está em [docs/CONFIGURACAO-FIREBASE.md](docs/CONFIGURACAO-FIREBASE.md).
