# Pulso pela câmera (rPPG no navegador)

Medição **experimental** da frequência cardíaca em tempo real pela câmera frontal, usando fotopletismografia remota (rPPG).
O app é HTML/CSS/JavaScript puro: não tem backend, build nem dependências instaladas. Funciona no Android Chrome, no iPhone Safari e no computador.

> ⚠️ **Não é um dispositivo médico.** Uso educacional e experimental. Não use para diagnóstico nem para decisões de saúde.

## Como funciona

1. **Captura**: `getUserMedia` com a câmera frontal (`facingMode: "user"`, 640×480, cerca de 30 fps).
   Depois de cerca de 2 s, o app tenta travar a exposição e o balanço de branco no valor atual. A tela mostra se conseguiu.
   Em geral isso funciona no Android Chrome. O iOS não permite.
2. **Rosto**: o FaceLandmarker do MediaPipe (`@mediapipe/tasks-vision` via CDN, modo VIDEO) roda num canvas de 320 px.
   Usa GPU e cai para CPU se a GPU falhar ou for lenta demais.
3. **ROIs**: testa e as duas bochechas, como polígonos de landmarks. A média RGB é calculada em **resolução nativa**
   com uma máscara em canvas e combinada com peso pelo número de pixels.
4. **Sinal**: a cada 250 ms, os últimos 12 s passam por:
   - reamostragem para 30 Hz (com os timestamps reais);
   - método GREEN, CHROM ou POS;
   - detrend linear;
   - Butterworth passa-banda de 0,7 a 4 Hz, ordem 3, fase zero, com coeficientes calculados em JS;
   - FFT dos últimos 10 s (janela de Hann, zero-padding ≥ 8x, interpolação do pico), que dá o BPM e o SNR.
5. **Confiança**, em palavras: "Medida confiável" (SNR ≥ 5 dB), "Medida razoável" (0 a 5 dB) e
   "Sinal fraco: melhore a luz" (< 0 dB). "Muito movimento" tem prioridade quando a cabeça se mexe demais.
   O BPM exibido é a mediana das últimas 5 estimativas com SNR ≥ 0 dB. Os limiares ficam em `js/guide.js`.

## Fluxo da interface

`Início → Posicionar → Calibrar (10 s) → Medindo → Resumo`

- **Posicionar**: contorno oval sobre o vídeo. Fica cinza sem rosto, vermelho com o rosto fora do centro, longe ou
  perto demais, e verde quando está bom. Com o rosto bom por 1 s, a calibração começa.
- **Calibrar**: contagem regressiva de 10 s. A onda do pulso aparece a partir de 2 s.
- **Medindo**: BPM grande, coração no ritmo, onda e confiança em palavras.
- Se o rosto sumir por mais de 2 s, o buffer é zerado e o app volta a **Posicionar** com um aviso.
- **Parar** mostra o resumo: média dos BPMs com "Medida confiável" e a duração.
- Os detalhes técnicos (método, SNR, fps, detector, exposição/WB, CSV) ficam no painel **Modo pesquisa**,
  oculto por padrão. Para mostrá-lo, abra o app com `?pesquisa=1` na URL
  (ex.: `https://<seu-usuario>.github.io/rppg-web/?pesquisa=1`). A chave é a constante `RESEARCH_PARAM` em `js/main.js`.

| Método | Ideia |
|---|---|
| **GREEN** (Verkruysse 2008) | Só o canal verde. Simples, mas sensível a luz e movimento. |
| **CHROM** (de Haan & Jeanne 2013) | X = 3R−2G, Y = 1,5R+G−1,5B, filtrados no buffer inteiro. α = σX/σY em janelas de 1,6 s (Hann, overlap-add de 50%). |
| **POS** (Wang et al. 2017) | Projeção no plano ortogonal ao tom de pele, em janelas de 1,6 s, com overlap-add. |

## Estrutura

```
index.html        interface
css/style.css     estilos (mobile-first, tema escuro)
js/main.js        orquestração (estados do fluxo, loop por frame + DSP periódico)
js/capture.js     câmera, trava de exposição/WB, loop requestVideoFrameCallback (fallback rAF)
js/roi.js         FaceLandmarker, índices das ROIs, máscara e média RGB
js/methods.js     GREEN, CHROM, POS — metodo([R, G, B], fs) → pulso
js/signal.js      reamostragem, detrend, Butterworth/filtfilt, FFT, BPM, SNR
js/recorder.js    gravação por frame e exportação CSV
js/guide.js       regras do fluxo: enquadramento, movimento, confiança, resumo (e seus limiares)
js/ui.js          telas, indicador de estado, contorno oval, contagem, BPM, onda, Modo pesquisa
js/tests.js       testes sintéticos do DSP e do fluxo guiado
tests.html        roda os testes no navegador
tools/            servidor local e executor de testes (Node, opcionais)
```

## Usar localmente

A câmera só funciona em **HTTPS** ou em **localhost**. Qualquer servidor estático serve. Com Node instalado:

```bash
node tools/serve.mjs          # http://localhost:8000
```

Outras opções: `npx serve .` ou `python -m http.server 8000`.
Abrir o `index.html` direto pelo arquivo (`file://`) **não funciona**, porque os módulos ES e a câmera exigem um servidor.

Testes do DSP:

```bash
node tools/run-tests.mjs      # headless, no terminal
```

Ou abra `http://localhost:8000/tests.html` no navegador.

Parâmetros de URL: `?pesquisa=1` mostra o **Modo pesquisa**; `?delegate=cpu` força o FaceLandmarker a usar a CPU
(podem ser combinados: `?pesquisa=1&delegate=cpu`).

## Publicar no GitHub Pages

1. Crie um repositório no GitHub (por exemplo `rppg-web`) e envie o código:
   ```bash
   git remote add origin https://github.com/<seu-usuario>/rppg-web.git
   git push -u origin main
   ```
2. No repositório, vá em **Settings → Pages**.
3. Em **Build and deployment → Source**, escolha **Deploy from a branch**. Selecione a branch **main** e a pasta **/ (root)**, e clique em **Save**.
4. Em um ou dois minutos o site fica em `https://<seu-usuario>.github.io/rppg-web/`.
   O GitHub Pages já usa HTTPS, então a câmera funciona no celular.
5. Abra o link no celular, toque em **Medir batimentos** e permita a câmera.

O arquivo `.nojekyll` impede o GitHub Pages de processar o site com Jekyll.

## Exportar os dados (CSV)

O botão **Exportar CSV** (no **Modo pesquisa**, com `?pesquisa=1`) baixa a gravação. No iPhone, abre o menu de compartilhar ("Salvar em Arquivos").
O arquivo tem uma linha por frame:

| Coluna | Conteúdo |
|---|---|
| `t_ms` | tempo desde o início (ms), pelo relógio do frame (`captureTime`/`performance.now()`) |
| `face` | 1 se havia rosto com ROIs válidas |
| `r,g,b` | média combinada das 3 ROIs |
| `r_testa … b_bochD` | média de cada ROI (vazio se a ROI foi descartada) |
| `bpm`, `snr_db` | última estimativa exibida naquele instante |
| `metodo` | método selecionado |

Como os timestamps são reais (fps variável), reamostre antes de analisar, como faz `js/signal.js`.

## Dicas e limitações

- Use luz frontal forte e estável, fique parado, a 40–60 cm da câmera, com a testa e as bochechas visíveis.
- Luz piscando (algumas lâmpadas LED), movimento, fala e mudanças automáticas de exposição (no iOS) degradam o sinal.
- Peles mais escuras e pouca luz reduzem a amplitude do pulso. Compare CHROM e POS.
- O SNR mede a "limpeza" do pico, não se ele está certo: uma interferência periódica forte também pode dar SNR alto.
- Os primeiros 10 s servem de calibração (contagem regressiva). Um BPM só aparece depois disso.

## Créditos

Os algoritmos e os índices das ROIs seguem o projeto em Python
[AndreAzevedoCoder/heartbeat](https://github.com/AndreAzevedoCoder/heartbeat)
(`rppg/roi.py`, `rppg/methods.py`, `rppg/signal_processing.py`), usado como referência.

Artigos:
- W. Verkruysse, L. O. Svaasand, J. S. Nelson, "Remote plethysmographic imaging using ambient light", *Opt. Express*, 2008.
- G. de Haan, V. Jeanne, "Robust pulse rate from chrominance-based rPPG", *IEEE TBME*, 2013.
- W. Wang, A. C. den Brinker, S. Stuijk, G. de Haan, "Algorithmic principles of remote PPG", *IEEE TBME*, 2017.

Detecção facial: [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) (Google, Apache 2.0).
