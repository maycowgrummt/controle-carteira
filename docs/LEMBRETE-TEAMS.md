# Lembretes no Teams

A cada 2 horas, de segunda a sexta, às 8h, 10h, 12h, 14h, 16h e 18h (Brasília), chega um cartão no chat do Teams com:

- pedidos em análise (PS × WMS e BI), atrasados, comercial e logístico, com a variação desde ontem;
- totais da carteira: abertos, atrasados, com item agotado, travados e aguardando agendamento;
- os 10 pedidos em análise mais atrasados, com cliente e motivo do atraso;
- as pessoas responsáveis marcadas (@) e o botão "Abrir o Controle de Carteira".

## Como funciona

1. Toda vez que alguém do perfil Carteira ou Administrador carrega as planilhas, o site monta o cartão e grava em `alertas/resumo` no Firestore.
2. O GitHub Actions roda `automacao/alerta_teams.py` nos horários acima. O script entra com o usuário do robô, lê o cartão e o link do Workflow (`config/alertasLink`), coloca a hora e envia.
3. O Workflow do Teams (Power Automate) publica o cartão no chat.

Se ninguém carregou as planilhas no dia, o cartão sai com os dados da última carga e o aviso "as planilhas de hoje ainda não foram carregadas".

## Configuração (uma vez)

1. **Regras do Firestore.** Copie o `firestore.rules` no console do Firebase (Firestore Database > Regras > Publicar). Ele libera `alertas/`, `config/alertas` (quem marcar) e `config/alertasLink` (o link do Workflow, que só o Administrador e o robô leem).
2. **Usuário do robô.** No site, como Administrador, em Usuários, crie um usuário de perfil **Consulta**, com login `robo.alertas` e uma senha forte. O `firestore.rules` libera o link do Workflow só para esse login (função `ehRobo`); se usar outro login, mude lá também e publique as regras de novo.
3. **Segredos no GitHub.** No repositório, em Settings > Secrets and variables > Actions > New repository secret, crie:
   - `ROBO_USUARIO`: o login do robô (ex.: `robo.alertas`);
   - `ROBO_SENHA`: a senha dele.
4. **Workflow do Teams.** No chat de grupo, clique em … > Fluxos de trabalho (Workflows) e escolha o modelo "Postar em um chat quando uma solicitação de webhook for recebida". Conclua e copie o link.
5. **Ligar no site.** Como Administrador, clique no sino (Teams) do topo, cole o link e informe quem marcar, um por linha: `Nome; e-mail@ajover.com`. Clique em "Enviar teste agora" e depois em "Salvar".
6. **Testar o robô.** No GitHub, aba Actions > Lembrete no Teams > Run workflow. Em alguns segundos o cartão chega no chat.

## Observações

- O GitHub atrasa ou descarta agendamentos em horários de muito uso, principalmente na hora cheia. Por isso o robô roda aos 7 e aos 37 minutos de cada hora e só envia se a faixa de 2 horas (8h, 10h, 12h, 14h, 16h, 18h) ainda não teve lembrete. Se uma execução for descartada, a seguinte cobre, e o lembrete pode chegar até 1h30 depois do horário da faixa.
- Feriados não são considerados: o lembrete sai em qualquer dia útil.
- Em repositório público, o GitHub pausa agendamentos depois de 60 dias sem nenhum commit. Se isso acontecer, ele avisa por e-mail; basta reativar em Actions > Lembrete no Teams > Enable workflow.
- Para desligar, apague o link no botão Teams e salve. Para mudar os horários, altere o `cron` em `.github/workflows/lembrete-teams.yml` (o horário é UTC: Brasília + 3h) e a função `faixa` em `automacao/alerta_teams.py`.
- Se um envio falhar, o GitHub manda e-mail para o dono do repositório com o motivo.
