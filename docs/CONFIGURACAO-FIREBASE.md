# Configuração do Firebase

Projeto no Firebase: **controle-carteira** (`controle-carteira-81ba0`), plano Spark (gratuito).
Site: https://maycowgrummt.github.io/controle-carteira/

## 1. Ativar login e banco de dados (só uma vez)

1. Abra o [console do Firebase](https://console.firebase.google.com) e entre no projeto **controle-carteira**.
2. Em **Segurança → Authentication**, clique em **Vamos começar**. Na aba **Método de login**, ative **E-mail/senha** (só a primeira opção) e salve.
3. Ainda em Authentication, vá em **Configurações → Domínios autorizados → Adicionar domínio** e inclua `maycowgrummt.github.io`. Sem esse domínio o login não funciona no site.
4. Em **Bancos de dados e armazenamento → Firestore**, clique em **Criar banco de dados**: edição Standard, local `southamerica-east1 (São Paulo)`, modo de produção. Se a lista de locais não abrir, crie o banco pelo Google Cloud Console (foi assim neste projeto).

## 2. Publicar as regras de segurança

Faça isso sempre que o arquivo `firestore.rules` mudar.

1. No Firestore, abra a aba **Regras**.
2. Apague tudo, cole o conteúdo inteiro do `firestore.rules` e clique em **Publicar**.

Se aparecer "Sem permissão para esta ação" logo depois de uma atualização do site, quase sempre faltou publicar as regras novas.

## 3. Primeiro acesso (só uma vez)

1. Abra o site. A tela de login mostra o link "Primeiro acesso: configurar administrador".
2. Preencha nome, usuário e senha. Esse usuário vira o administrador.
3. Depois disso o link some. O administrador cria os outros usuários no botão de usuários (ícone de pessoas no topo).

## 4. Perfis

Administrador faz tudo, inclusive cadastrar usuários. Carteira carrega e atualiza as planilhas. Consulta só visualiza.

Para bloquear alguém, desmarque "Ativo" na lista de usuários. A pessoa perde o acesso na hora.

A `apiKey` que aparece em `js/config.js` pode ficar pública porque só identifica o projeto. Os dados são protegidos pelas regras do passo 2.

## 5. Onde ficam os dados da carteira

- `carteira/atual` guarda qual versão vale, quem carregou, quando, os nomes das planilhas e a lista de clientes com agenda.
- `cargas/{versão}/blocos/{n}` guarda as linhas da planilha de pedidos, só com as colunas que o painel usa, em blocos de até 400 mil caracteres.

Ao carregar planilhas novas, o app grava a versão nova, aponta `carteira/atual` para ela e apaga a versão antiga. Quem estiver com o site aberto recebe a carteira nova na hora.

Pedidos em análise:

- `analise/{AAAA-MM-DD}` guarda o retrato completo do dia (pedidos em análise e o status de todos os pedidos nas duas fontes).
- `analiseDias/{AAAA-MM-DD}` guarda só os números e a lista de pedidos em análise, usados no histórico.

O botão "Excluir dados" apaga a carteira para todos e só aparece para Administrador e Carteira. Ele não apaga o histórico de pedidos em análise.

As regras de negócio (agotado, paletizados, agendamento etc.) são calculadas no navegador a partir desses dados, então mudar uma regra que use colunas já enviadas não exige carregar as planilhas de novo.
