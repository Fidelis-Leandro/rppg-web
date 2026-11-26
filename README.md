# Pulso pela câmera

Mede a frequência cardíaca em tempo real só com a câmera do celular, direto no navegador, usando fotopletismografia remota (rPPG).

### ▶ [fidelis-leandro.github.io/rppg-web](https://fidelis-leandro.github.io/rppg-web/)

> ⚠️ **Não é um dispositivo médico.** Projeto educacional e experimental. Não use para diagnóstico.

## Como usar

1. Abra o link no celular e toque em **Medir batimentos**. Na primeira vez, permita o acesso à câmera.
2. Apoie o celular num lugar com luz de frente e encaixe o rosto no contorno até ele ficar verde.
3. Fique parado e sem falar durante os 10 s de calibração.
4. Acompanhe o BPM ao vivo e toque em **Parar** para ver o resumo da medição.

## Como funciona

A cada batimento, o volume de sangue na pele muda um pouco, e a cor da pele muda junto. A mudança é invisível a olho nu,
mas a câmera consegue captá-la. O app acompanha o rosto quadro a quadro, mede a cor média de regiões da pele e extrai
dessa série a frequência dominante:

1. **Rosto**: o MediaPipe Face Landmarker localiza 478 pontos do rosto em cada quadro.
2. **Regiões da pele**: testa e bochechas, recortadas a partir desses pontos.
3. **Sinal de cor**: média RGB das regiões ao longo do tempo, combinada pelos métodos GREEN, CHROM ou POS (POS é o padrão).
4. **Filtro**: remoção de tendência e passa-banda Butterworth de 0,7 a 4 Hz (42–240 BPM).
5. **BPM**: pico do espectro (FFT) dos últimos 10 s. A relação sinal-ruído (SNR) vira a confiança mostrada na tela.

Tudo roda no aparelho. Nenhuma imagem sai do navegador.

## Tecnologias

- HTML, CSS e JavaScript puro, sem framework, build nem dependências
- [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) (via CDN, GPU com fallback para CPU)
- GitHub Pages (hospedagem estática com HTTPS)

## Para desenvolvedores

```bash
node tools/serve.mjs        # http://localhost:8000 (a câmera exige localhost ou HTTPS)
node tools/run-tests.mjs    # testes do processamento de sinal e do fluxo guiado
```

Parâmetros de URL:
- `?pesquisa=1` mostra o **Modo pesquisa**: método, SNR, fps, status da câmera e exportação em CSV.
- `?delegate=cpu` força o detector de rosto a rodar na CPU.

```
index.html, css/   interface
js/                captura, rosto/regiões, métodos, processamento de sinal, fluxo e UI
tools/             servidor local e executor de testes (Node)
tests.html         testes no navegador
```

## Referências

- W. Verkruysse, L. O. Svaasand, J. S. Nelson, "Remote plethysmographic imaging using ambient light", *Optics Express*, 2008.
- G. de Haan, V. Jeanne, "Robust pulse rate from chrominance-based rPPG", *IEEE Transactions on Biomedical Engineering*, 2013.
- W. Wang, A. C. den Brinker, S. Stuijk, G. de Haan, "Algorithmic principles of remote PPG", *IEEE Transactions on Biomedical Engineering*, 2017.
