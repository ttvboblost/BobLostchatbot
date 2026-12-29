# BobLost Chatbot — APK pessoal

O APK Android usa o index.html Obsidian & Emerald fornecido pelo proprietário, integrado às rotas reais, sem cadastro, login Google, senha de usuário ou site administrativo público. A primeira abertura exige **uma ativação privada do aparelho**, para que possuir uma cópia do APK não seja suficiente para controlar o bot.

## Backend privado

O bot Baileys roda continuamente em um servidor Node.js com PostgreSQL persistente. GitHub armazena o código e compila, mas não é um servidor de WhatsApp contínuo. O APK não executa o bot localmente. Não se deve versionar banco, sessão WhatsApp, códigos ou tokens no GitHub.

No servidor, configure:
- `OWNER_APP_ONLY=true`
- `OWNER_DEVICE_SETUP_CODE`: valor novo, aleatório, gerado localmente com `openssl rand -hex 32`. Não coloque o valor no GitHub ou no APK.
- `DATABASE_URL`, `ADMIN_TOKEN` (32+ caracteres), `SESSION_SECRET` (preservar o existente).
- HTTPS válido; proxy reverso configurado para encaminhar `X-Forwarded-Proto`. O backend em modo pessoal aceita a origem Android `https://localhost`.

As migrações são automáticas. O modo pessoal bloqueia a interface web, login por cookie e Google OAuth. A API exige o token do aparelho nos endpoints administrativos; healthcheck continua disponível para o servidor de hospedagem.

Na primeira abertura do APK informe somente a URL HTTPS do servidor e o código privado. O servidor aceita um dispositivo ativo por vez, guarda apenas hashes e impede reutilizar o código. O token fica cifrado no aparelho com Android Keystore; não é salvo em localStorage nem em backups. As próximas aberturas entram direto no painel.

### Perda ou troca do celular

Para uma troca planejada, configure temporariamente `OWNER_DEVICE_ALLOW_REPLACE=true` e um novo `OWNER_DEVICE_SETUP_CODE`. O aparelho anterior permanece autorizado até o consumo do código novo, que substitui o token de forma atômica e não pode ser reutilizado. Não afeta o WhatsApp. Após a reativação, desative a opção de troca. Nunca publique a chave de assinatura.

Alternativamente, em um terminal confiável do servidor, chame `POST /api/owner/revoke` com o header `Authorization: Bearer $ADMIN_TOKEN` sobre HTTPS. Troque `OWNER_DEVICE_SETUP_CODE` por um código novo e reinicie a API. O aparelho antigo deixa de ter acesso. Nunca envie o token em chat nem copie para o código. Não precisa desvincular o WhatsApp para trocar o aparelho de controle.

## Compilar

Com JDK 21, SDK Android 35, Node 22 e pnpm 10.32.1:

```sh
pnpm install --frozen-lockfile
VITE_OWNER_APP=true PORT=5000 BASE_PATH=./ pnpm --filter @workspace/boblost-admin build
cd mobile
npm ci
npx cap add android # somente uma vez
npx cap sync android
node prepare-android.mjs
cd android
./gradlew assembleRelease
```

Assine o APK release com a mesma chave privada usada nas versões anteriores. Nunca commite a chave ou a senha. A pipeline do GitHub valida o build, mas só disponibiliza o APK debug como artefato em repositório privado mediante execução manual. Distribua o release assinado exclusivamente pelo canal privado do proprietário.

## Validação real

O painel deve ser aberto em um aparelho Android, ativado e usado contra a API publicada. Testar QR, reconexão, persistência após reinício, comandos em um grupo autorizado, !afk e menções. Os testes automatizados não substituem esse pareamento real.

## Hospedagem sem mensalidade
A configuração Render usa o plano Free (sem banco pago). O banco PostgreSQL externo deve usar o **Session pooler** na porta 5432 com TLS e URL completa em `DATABASE_URL`; para outro aplicativo no mesmo projeto, `BOBLOST_DB_SCHEMA=boblost_chatbot` isola as tabelas do bot em um schema separado. Nunca armazene a URL com senha no Git.

O Render pode suspender o processo após 15 minutos sem tráfego. Na abertura do APK, a tela aguarda a saúde da API por até dois minutos, sem enviar credenciais até o servidor estar pronto. A sessão do WhatsApp permanece no banco e é restaurada no startup quando o vínculo ainda é válido. Não é uma garantia de conexão 24/7 no plano Free.
