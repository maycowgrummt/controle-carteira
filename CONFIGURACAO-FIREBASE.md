# Configuração do Firebase: Controle de Carteira

Projeto no Firebase: **controle-carteira** (`controle-carteira-81ba0`), plano Spark (gratuito).
Site: https://maycowgrummt.github.io/controle-carteira/

## 1. Ativar login e banco de dados (só uma vez)
1. [Console do Firebase](https://console.firebase.google.com) → projeto **controle-carteira**.
2. **Segurança → Authentication → Vamos começar** → aba **Método de login** → ative **E-mail/senha** (só a primeira opção) → **Salvar**.
3. Ainda em Authentication: **Configurações → Domínios autorizados → Adicionar domínio** → `maycowgrummt.github.io`. Sem isso o login não funciona no site.
4. **Bancos de dados e armazenamento → Firestore → Criar banco de dados** → edição Standard → local **southamerica-east1 (São Paulo)** → **modo de produção**.

## 2. Publicar as regras de segurança (sempre que o arquivo `firestore.rules` mudar)
1. **Firestore → aba Regras**.
2. Apague tudo, cole o conteúdo inteiro do arquivo `firestore.rules` e clique em **Publicar**.

Se aparecer "Sem permissão para esta ação" logo depois de uma atualização, quase sempre é porque as regras novas ainda não foram publicadas.

## 3. Primeiro acesso (só uma vez)
1. Abra o site. Na tela de login aparece **"Primeiro acesso: configurar administrador"**.
2. Preencha nome, usuário e senha. Esse usuário vira o administrador.
3. Depois disso o link some. Os demais usuários são criados pelo admin no botão **Usuários** (ícone de pessoas no topo).

## 4. Perfis
- **Administrador**: tudo, inclusive cadastrar usuários.
- **Carteira**: carrega e atualiza as planilhas.
- **Consulta**: só visualiza.

Para bloquear alguém, desmarque **Ativo** na lista de usuários: a pessoa perde o acesso na hora.

A `apiKey` que aparece em `js/config.js` pode ficar pública: ela só identifica o projeto. Quem protege os dados são as regras do passo 2.

## 5. Onde ficam os dados da carteira
- `carteira/atual`: qual versão vale, quem carregou, quando, nomes das planilhas e a lista de clientes com agenda.
- `cargas/{versão}/blocos/{n}`: as linhas da planilha de pedidos (só as colunas que o painel usa), em blocos de até ~450 KB.
- Ao carregar planilhas novas, o app grava a versão nova, troca o ponteiro em `carteira/atual` e apaga a versão antiga. Quem estiver com o site aberto recebe a carteira nova na hora.
- **Excluir dados** apaga a carteira para todos (só Administrador e Carteira).
- As regras de negócio (agotado, paletizados, agendamento etc.) são calculadas no navegador a partir desses dados.
