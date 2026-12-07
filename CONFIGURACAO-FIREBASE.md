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
