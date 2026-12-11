import { describe, expect, it, vi } from 'vitest';
import {
  clampPanOffset,
  clampZoomScale,
  computeNextDoubleTapScale,
  getTouchActionForScale
} from '../../src/ui/pinchZoom.js';
import { sharePdfBlobWithFallback } from '../../src/pdf/pdfExport.js';

describe('pinchZoom — matemática de zoom, pan limitado e touch-action', () => {
  it('limita escala entre 1x e 4x e alterna duplo toque entre 1x e 2.5x', () => {
    expect(clampZoomScale(0.5)).toBe(1);
    expect(clampZoomScale(2.2)).toBe(2.2);
    expect(clampZoomScale(10)).toBe(4);

    expect(computeNextDoubleTapScale(1)).toBe(2.5);
    expect(computeNextDoubleTapScale(2.5)).toBe(1);
  });

  it('mantém pan-y em 1x (rolagem livre) e alterna para none quando ampliado', () => {
    expect(getTouchActionForScale(1)).toBe('pan-y');
    expect(getTouchActionForScale(2.5)).toBe('none');
  });

  it('limita pan às bordas da imagem ampliada e zera em 1x', () => {
    expect(clampPanOffset(120, -80, 1, 360, 500)).toEqual({ tx: 0, ty: 0 });
    // Em 2x sobre 400x600, deslocamento máximo é ±200 em X e ±300 em Y
    expect(clampPanOffset(350, -450, 2, 400, 600)).toEqual({ tx: 200, ty: -300 });
    expect(clampPanOffset(-50, 80, 2, 400, 600)).toEqual({ tx: -50, ty: 80 });
  });
});

describe('pdfExport — Web Share API segura (iOS) e tratamento de AbortError', () => {
  it('chama navigator.share com File PDF quando suportado e trata AbortError silenciosamente', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const canShareMock = vi.fn().mockReturnValue(true);

    vi.stubGlobal('navigator', { share: shareMock, canShare: canShareMock });
    const blob = new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' });

    const okRes = await sharePdfBlobWithFallback(blob, 'teste.pdf', 'Teste');
    expect(okRes.status).toBe('shared');
    expect(shareMock).toHaveBeenCalledTimes(1);
    const arg = shareMock.mock.calls[0][0];
    expect(arg.files).toHaveLength(1);
    expect(arg.files[0].name).toBe('teste.pdf');
    expect(arg.files[0].type).toBe('application/pdf');

    // Simula cancelamento do usuário (AbortError) — deve retornar cancelled sem lançar erro
    const abortErr = new Error('Share canceled');
    abortErr.name = 'AbortError';
    shareMock.mockRejectedValueOnce(abortErr);

    const cancelRes = await sharePdfBlobWithFallback(blob, 'teste.pdf', 'Teste');
    expect(cancelRes.status).toBe('cancelled');

    vi.unstubAllGlobals();
  });
});
