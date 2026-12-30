# BobLost Chatbot — implantação e homologação

O GitHub versiona código, workflows e configuração. GitHub Pages não executa o
processo Node.js/Baileys nem um banco de dados: mantenha **uma instância contínua**
com PostgreSQL persistente. Não guarde o banco, QR, chaves do WhatsApp ou Secrets
no repositório. Não use GitHub Actions como servidor permanente.

## GitHub Container Registry
O workflow Container constrói a imagem no PR e publica a imagem versionada no
GHCR apenas na main. O GitHub armazena a imagem, não executa o bot continuamente.
Um servidor com Docker pode usar o código diretamente ou baixar a imagem
`ghcr.io/ttvboblost/boblostchatbot:latest` após a publicação.

## Opção A: Render Free + Supabase (APK pessoal)
- Render Free pode suspender o processo após inatividade; não garante WhatsApp 24h.
  O APK solicita /api/healthz e aguarda a inicialização ao abrir.
- Use o Session pooler (porta 5432) do Supabase escolhido como DATABASE_URL.
  BOBLOST_EXPECT_SUPABASE_REF deve conter o identificador desse projeto.
  A validação TLS é obrigatória; DATABASE_SSL_CA permite fornecer o certificado
  raiz do Supabase, se necessário.
- BOBLOST_DB_SCHEMA=boblost_chatbot mantém os dados em um schema separado.
- OWNER_APP_ONLY=true desativa o painel público; OWNER_DEVICE_SETUP_CODE permite
  a ativação inicial de um dispositivo autorizado. Não inclua secrets no APK.
- Use o render.yaml, sem contratar serviços pagos.
- O servidor precisa do DATABASE_URL válido antes de iniciar. Não use a URL HTTP
  nem a chave publicável do Supabase como conexão PostgreSQL.

## Opção alternativa: hospedagem contínua
- Preserve o banco atual e o SESSION_SECRET; faça backup privado antes de publicar.
- Utilize Node 22+ e pnpm 10.32.1. Instale com `pnpm install --frozen-lockfile`.
- Build: `pnpm --filter @workspace/api-server build && pnpm --filter @workspace/boblost-admin build`.
- Start: `pnpm --filter @workspace/api-server start`. PORT é fornecida pelo host.
- Configure DATABASE_URL, ADMIN_TOKEN e SESSION_SECRET (últimos dois com 32+ caracteres).
- A inicialização aplica a migração aditiva versionada em uma transação e cria os comandos
  iniciais uma única vez, preservando entradas existentes.
- Utilize HTTPS no domínio público. API e painel servidos juntos; /api/healthz verifica a API/banco.
- Uma réplica. Não suspenda a instância em inatividade.

## Opção B: mini banco no mesmo servidor
O compose.yaml contém um PostgreSQL 16 privado, com volume permanente e sem porta
externa, mais o app. Copie .env.example para .env no host; gere valores distintos
usando `openssl rand -hex 32`. Não troque SESSION_SECRET se restaurar dados antigos.
Execute `docker compose up -d --build`. Configure o proxy HTTPS da hospedagem
para localhost:8080. O cookie é Secure em produção. Faça backups do volume via
pg_dump, nunca com dados no Git. Não execute `docker compose down -v`.

## Login Google
Crie/edite um cliente OAuth Web no Google Cloud, com URI autorizada
`https://SEU-DOMINIO/api/admin/session/google/callback`. Configure
GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI e GOOGLE_ALLOWED_EMAILS
(lista de e-mails autorizados separada por vírgula, sem abrir o painel a terceiros).
O token administrativo permanece como recuperação e API de manutenção; a senha
não é armazenada no navegador. O login Google não cria instâncias multiusuário.

## Homologação obrigatória antes de colocar em produção
1. API e migrations com banco descartável; reiniciar e confirmar dados preservados.
2. Login, logout e revogação da sessão; Google real com conta autorizada e rejeição de outra conta.
3. Parear com QR; expirar, atualizar, reiniciar, desconectar e reconectar.
   Desvincular somente em conta de teste se desejar gerar um novo pareamento do zero.
4. Autorizar dois grupos de teste. Testar !liveon, !menu, !comandos, !status, criação e edição
   de comando; verificar mensagem no grupo de origem e silêncio em grupo bloqueado/privado.
5. Mandar comandos pela conta vinculada e por outro participante; verificar ausência
   de loops e duplicatas. AFK motivo, menção, texto/figurinha de retorno e duração.
6. Interromper rede e verificar fila de respostas (até 5 tentativas, expira em 24h).
   "accepted" no outbox significa aceite do socket; "delivered" requer evento ACK de entrega, não confirmação de leitura por todos os membros.
7. Instalar PWA no navegador com HTTPS. APK Capacitor exige validação própria de
   sessão cross-origin; não é homologado por este fluxo.
8. Backup do banco de produção, confirmação do domínio/host e teste real antes de migrar.
