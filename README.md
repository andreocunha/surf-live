# SurfLive

Painel independente para acompanhar surfe ao vivo. Exibe baterias, ondas, notas dos juízes e a transmissão da WSL em português ou inglês. Também funciona no celular e no modo somente placar.

[![Publicar no Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/andreocunha/surf-live)

## Rodando

No Mac com as dependências instaladas, dê dois cliques em **Abrir Surf.command**. O atalho abre o Safari com a versão atual na porta 3456 ou usa a 3457 se a antiga estiver em execução. Deixe a janela do servidor aberta enquanto assiste.

Para iniciar pelo terminal, use Node.js 22 ou 24.

```bash
npm ci
npm start
# abra http://localhost:3000
```

Execute `npm test` para rodar os testes.

## Hospedagem

O servidor Node.js consulta o evento em intervalos regulares, mantém o placar em memória e envia as mudanças por SSE. Use um serviço web com um processo Node.js de longa duração.

### Render

1. Clique em [Publicar no Render](https://render.com/deploy?repo=https://github.com/andreocunha/surf-live) e revise o serviço definido em [render.yaml](render.yaml). O arquivo seleciona o plano gratuito e deixa as atualizações de código manuais.
2. Para acompanhar outro evento, defina `WSL_URL` com a URL da página de transmissão do evento. O padrão é o post do Pipe Masters. A disponibilidade do placar e do vídeo depende da fonte.
3. Confirme a publicação e abra o endereço fornecido pelo Render. A rota `/healthz` verifica se o servidor responde, mesmo quando a WSL está indisponível.

Para configurar manualmente, crie um [Web Service](https://render.com/docs/web-services) Node.js com `npm ci` para instalar e `npm start` para iniciar. O Render fornece `PORT` e `RENDER_EXTERNAL_URL`. O link e o QR code da TV usam esse endereço. A descoberta automática de TVs Samsung fica disponível apenas ao rodar na rede local.

No [plano gratuito](https://render.com/docs/free), o serviço pode entrar em repouso após 15 minutos sem tráfego de entrada. O disco é temporário. O cache de notas pode ser perdido em repouso, reinícios ou novas publicações. O servidor recria o cache conforme consulta as baterias disponíveis. Para manter a coleta contínua mesmo sem visitantes, escolha uma instância que permaneça ativa.

### Vercel

Para usar a Vercel com a arquitetura atual, mantenha o servidor em um serviço separado e adapte as chamadas do frontend para esse endereço. As [Vercel Functions têm duração limitada](https://vercel.com/docs/functions/configuring-functions/duration), o que interromperia o processo contínuo de atualização do placar.

## Como funciona

```
WSL (JSON da página do evento) ──a cada 15s──▶ server.js ──SSE──▶ navegadores
  · masculino e feminino (statEventId), rodadas e baterias
  · bateria na água, com todas as ondas
WSL /wave-judges-scores?waveId=…     ──▶ notas de cada juiz (com bandeira)
WSL "View details" da bateria         ──▶ sob demanda, ao clicar numa bateria
WSL página do evento (PT e EN)       ──a cada 5 min──▶ IDs dos vídeos ao vivo
WSL /v1/video/publishpoint           ──no navegador──▶ playlist HLS do idioma selecionado
YouTube /channel/<id>/live            ──a cada 2 min──▶ live atual do canal
```

- As requisições AJAX da WSL só devolvem JSON com o parâmetro `pbv` (versão do site) e o cabeçalho `Ajax-Request: <requestName>`. O servidor pega o `pbv` da página e o renova sozinho quando o site é atualizado.
- Rodadas em andamento são atualizadas a cada ciclo; próximas, a cada minuto; encerradas, a cada 10 minutos.
- Os detalhes das baterias encerradas (ondas e juízes) ficam salvos em `data/cache.json` e não são buscados de novo.
- `lib/parse.js`: lê o HTML/JSON da WSL (`.hot-heat`, rodadas, abas, juízes, fotos).
- `public/index.html`: vídeo, bateria na água, abas Masculino/Feminino, rodadas, chaveamento em árvore e o detalhe de cada bateria.

## Configuração (variáveis de ambiente)

| Variável | Padrão | O que faz |
|---|---|---|
| `WSL_URL` | post do Pipe Masters | URL da página "Watch" do evento em worldsurfleague.com |
| `POLL_MS` | `15000` | Intervalo do polling (mínimo 10000; a WSL faz cache de 20 s) |
| `YT_PT` | canal WSL Brasil | ID do canal (`UC…`) ou do vídeo no YouTube para PT |
| `YT_EN` | canal World Surf League | ID do canal (`UC…`) ou do vídeo no YouTube para EN |
| `PORT` | `3000` | Porta HTTP |
| `PUBLIC_URL` | `RENDER_EXTERNAL_URL` ou IP da rede local | Endereço completo do site, incluindo o protocolo, usado no link e no QR code da TV |

Um ID de vídeo em `YT_PT`, `YT_EN`, `?yt_pt=ID_DO_VIDEO` ou `?yt_en=ID_DO_VIDEO` força o YouTube para aquele idioma.

## Baterias e notas

- No celular, os detalhes de uma bateria e as opções de TV abrem em um painel inferior. Arraste pelo cabeçalho para fechar ou use o botão de fechar.
- O topo dos detalhes traz a colocação publicada pela WSL, a média das ondas que já receberam nota e o total oficial. Zeros entram na média. As notas que contam para o total ficam destacadas na tabela. Deslize a tabela para ver mais ondas e toque nas seções abaixo para abrir as notas de cada juiz ou as condições do mar.
- Assim que uma onda pendente aparecer no placar da WSL, o app exibe a avaliação junto ao atleta. Com o identificador da onda e o painel conectado, o servidor consulta os votos pendentes a cada três segundos, além da atualização normal do placar. Cada nova parcial chega pelo evento `judges`. As parciais não alteram a classificação. Se a WSL só liberar as notas individuais junto com a média, os espaços ficam em espera até lá.
- Reinicie o servidor para ativar as atualizações parciais depois de atualizar o código.

## Vídeo e placar

- Na página principal, a capa é uma foto estática. Só o botão de reprodução inicia a busca do vídeo. **Somente placar** oculta a capa. **Desligar vídeo** interrompe a transmissão, libera o player e mantém as notas. **Mostrar vídeo** traz a capa de volta. No hls.js, pausar suspende o carregamento de novos segmentos e mantém as atualizações da playlist. Para parar o vídeo por completo, use **Desligar vídeo**.
- Os botões **PT** e **EN** escolhem a transmissão. O vídeo inicia com som ao tocar em play. Se o navegador bloquear a reprodução com áudio, toque em play novamente. Na TV, o app tenta iniciar sem som se a reprodução automática com áudio for bloqueada. O botão de expansão ocupa a largura do painel no computador. Com o celular em pé o placar fica abaixo da transmissão. Ao virar de lado com o vídeo ligado, o player ocupa a área visível do navegador e os avisos ficam ocultos. Para voltar ao placar, use o botão no canto superior direito ou gire de volta. Toque no número de ondas para mostrar as notas dos juízes.
- Use a lua ou o sol no cabeçalho para trocar de tema. O app lembra o tema, o modo somente placar, o idioma, a TV e as abas escolhidas. A página dedicada da TV mantém o início automático, salvo se a opção de ver somente o placar estiver ativa nesse navegador.
- Sem dados atuais do post 557335, o servidor pode exibir baterias encerradas do Pipe Masters já presentes no arquivo local de resultados. Essas baterias são identificadas como salvas.
- O botão **15 s** volta até 15 segundos dentro do intervalo que a transmissão da WSL disponibiliza. **Voltar ao vivo** retorna ao trecho mais recente. O app não grava a transmissão para fazer isso.
- O hls.js desativa intervalos externos do tipo *interstitial*, solicita os segmentos com `no-store` via Fetch e mantém uma janela de reprodução curta. O alvo é preservar cerca de 24 segundos anteriores, com 12 a 24 segundos à frente dependendo da qualidade e da duração dos segmentos. Esses parâmetros não limitam toda a memória do navegador. O tempo exibido no controle do vídeo não indica o volume de dados armazenado. O app não salva o vídeo em armazenamento persistente. O HLS nativo, usado para manter o AirPlay, e o player do YouTube controlam o próprio cache e os anúncios. A imagem de um comercial incorporado pela emissora não pode ser separada do sinal pelo player. Quando a WSL fornece os dois sinais, o app tenta trocar de PT para EN nos intervalos identificados por CUE-OUT ou SCTE35-OUT na playlist. Aguarda CUE-IN ou SCTE35-IN e três trechos após o intervalo para voltar. Durante essa troca, apenas a playlist de texto do sinal brasileiro é consultada a cada quatro segundos. O HLS nativo também precisa consultar essa playlist em português para a detecção.
- Se a produção inserir propaganda sem marcação, use **Pular intervalo** para assistir temporariamente em inglês e **Voltar ao PT** para retornar. Para manter o inglês, selecione **EN**. A troca pode levar alguns segundos e depende de a edição em inglês continuar mostrando a bateria. A troca automática não se aplica ao YouTube nem ao AirPlay em uso.
- O servidor identifica os players ao vivo do post configurado e envia os IDs em `wslVideo` pelo SSE. O navegador consulta a API da WSL e reproduz o vídeo direto da fonte com HLS nativo ou hls.js 1.6.13 via jsDelivr. Atualizações das notas preservam o player.
- Se a transmissão estiver indisponível, o app procura uma live do evento no canal correspondente do YouTube e oferece o link da WSL no idioma selecionado.
- Rode `node --test` para testar a seleção dos vídeos, a resolução das playlists e o cancelamento da transmissão anterior.

## Próxima chamada

- O painel e o modo TV mostram a próxima chamada do evento com horas, minutos e segundos.
- O servidor consulta a página inicial da WSL a cada 30 segundos, após terminar a consulta anterior. Uma mudança de horário é enviada aos navegadores pelo evento SSE `next-call`. Os segundos são calculados no navegador a partir do horário de destino.
- O contador corresponde ao evento configurado em `WSL_URL`. Chamadas de outras etapas e contagens para o início de um evento são ignoradas.
- Ao chegar a zero, o painel aguarda uma atualização da WSL. Se a consulta falhar, ele informa que está aguardando confirmação e oculta uma contagem que esteja sem confirmação há mais de dois minutos.
- `GET /api/next-call` retorna o horário em UTC, a última confirmação, o endereço da fonte e o relógio do servidor. Reinicie o servidor após atualizar o código para disponibilizar essa rota e o novo evento SSE.

## Ver na TV

1. Conecte o computador e a TV à mesma rede local e ligue a TV.
2. No Safari, inicie o vídeo, espere carregar e clique em **Ver na TV**. Escolha a TV na lista do AirPlay. O vídeo vai para a TV e as notas ficam no Mac. Ative o som no player se necessário.
3. Para mostrar também as notas, use **Central de Controle → Espelhamento de Tela** no Mac e escolha a janela do app. Para tentar abrir o painel diretamente no navegador da TV, clique em **Outras opções de TV** abaixo do vídeo no Safari ou em **Ver na TV** nos demais navegadores. Escolha a TV na lista da rede local e aceite o pedido de **Surf ao vivo** se aparecer. A abertura depende do modelo.

A busca usa SSDP na rede IPv4 do servidor. O app consulta a identificação da Samsung na porta 8001 e envia o endereço ao navegador Tizen pela conexão de controle remoto. O seletor lembra o último aparelho no navegador. O servidor não salva tokens de pareamento.

Se a TV não aparecer, atualize a lista. Se a rede bloquear a descoberta ou a TV não permitir a abertura do navegador, use **Conectar pelo endereço**. O QR code abre o modo TV no celular. O seletor também oferece AirPlay, Google Cast ou o seletor nativo quando disponíveis para enviar só o vídeo.

A descoberta funciona no servidor local, pelo endereço IP local ou localhost. Use o app apenas em uma rede confiável. A página `/tv` pode ser aberta diretamente com `?language=pt` ou `?language=en`.

## Usando no seu app

- `GET /api/state`: estado atual em JSON (eventos → rodadas → baterias, bateria na água, juízes).
- `GET /api/heat?event=<statEventId>&id=<heatId>`: detalhes de uma bateria (todas as ondas, notas dos juízes, condições do mar).
- `GET /api/stream`: SSE com eventos `state` (estado completo), `judges` (notas por onda, inclusive parciais) e `waves` (novas notas oficiais).

```js
const es = new EventSource('https://seu-servidor/api/stream');
es.addEventListener('state', (e) => console.log(JSON.parse(e.data)));
es.addEventListener('waves', (e) => console.log('ondas novas', JSON.parse(e.data)));
```

## Limitações

- A fonte é o HTML do site da WSL. Se mudarem o layout, `lib/parse.js` precisa de ajuste.
- Os termos de uso do site da WSL não autorizam coleta automatizada. Para uso comercial, peça à WSL uma licença ou um feed de dados.

## Capa

A imagem ilustrativa em `public/pipeline.webp` foi gerada com a ferramenta integrada de geração de imagens e comprimida em WebP.

<details><summary>Prompt da capa</summary>

Use case: photorealistic-natural. Asset type: full-bleed 16:9 landscape editorial sports photograph for surf broadcast poster. A spectacular, massive, perfect hollow barreling wave at Banzai Pipeline, Hawaii, an athletic adult male pro surfer in a bright orange red competition jersey and black board shorts crouched low balancing on a white shortboard speeding out of the barrel towards the viewer's left with a long trail of fine spray. Place surfer clearly on RIGHT third of the frame, at x=70%, y=60%, height about 24% of image. Dynamic oblique water-level telephoto perspective. Dramatic luminous turquoise aquamarine glass wall on left curling overhead with fine parallel water striations and surface ripples, deep petrol teal shadow inside the tube, white crashing foam and crisp sunlit mist flying on right. Center of image is clear of surfer, just beautiful water. Rich contrast natural daylight, authentic surf magazine cover photo, extraordinary crisp detail, cinematic and exhilarating yet clean. No text, no logos, no marks, no graphics, no controls, no borders, no land or other people. Wide 16:9.

</details>
