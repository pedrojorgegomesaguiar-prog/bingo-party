# 🎱 Bingo Party

Bingo multiplayer em tempo real (Node.js + Socket.IO). O servidor controla sorteio, cartelas, marcações e validação de vitória; o navegador só mostra o estado.

## Rodar no seu computador
```bash
npm install
npm start          # abre em http://localhost:3000
npm test           # teste automático de sala, sorteio, marcação, vitória e reconexão
```
**Jogar com amigos na mesma rede Wi-Fi:** descubra o IP do PC (`ipconfig` / `ifconfig`) e abra `http://SEU-IP:3000` nos celulares.

## Publicar de graça (precisa de um servidor Node com WebSocket)
Cloudflare Pages e Netlify servem só arquivos estáticos, então **não** rodam o servidor do bingo. Use:

**Render (mais fácil)**
1. Suba esta pasta para um repositório no GitHub.
2. Em render.com: *New → Web Service* → escolha o repositório (o `render.yaml` já configura tudo).
3. Build: `npm install` • Start: `npm start` • Plano Free.
4. Compartilhe a URL `https://seu-app.onrender.com`.

Alternativas gratuitas: Railway, Koyeb, Fly.io (mesmos comandos).

**Atenção ao plano grátis do Render:** o serviço "dorme" após ~15 min sem uso (o primeiro acesso demora ~30s) e o disco é temporário, então `data/stats.json` (estatísticas) pode ser apagado em novos deploys. Para estatísticas permanentes, use um disco persistente (`DATA_FILE=/caminho/do/disco/stats.json`) ou um serviço com volume.

## Como jogar
1. Escolha apelido, avatar e cor em **Perfil**.
2. **Criar sala** (nome, máx. de jogadores, pública/privada, modo, intervalo, rodadas, marcação automática) e envie o convite (código ou link `?sala=CODIGO`).
3. O anfitrião toca em **Iniciar partida**. Marque os números sorteados e toque **BINGO!**.

Modos: tradicional (linha/coluna/diagonal), cartela cheia, rápido (sorteio a cada 2s; linha, coluna, diagonal ou 4 cantos) e personalizado (anfitrião escolhe as condições).

## Estrutura
```
server.js        servidor: salas, sorteio, validação, estatísticas
public/          index.html, style.css, app.js (cliente)
test/test.js     teste end-to-end com clientes Socket.IO reais
data/stats.json  estatísticas (criado automaticamente)
```
