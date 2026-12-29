import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFilaEsperaConfig, isFilaEsperaEnabled } from './fila-espera';
import { isFilaEsperaAtivaPara } from '../whatsapp/config';

afterEach(() => vi.unstubAllEnvs());

describe('configuração da fila de espera', () => {
    it('vem desligada e com os padrões combinados', () => {
        vi.stubEnv('FILA_ESPERA_ENABLED', undefined);
        expect(isFilaEsperaEnabled()).toBe(false);
        expect(getFilaEsperaConfig()).toEqual({
            prazoMinutos: 30,
            prazoMesmoDiaMinutos: 10,
            horaInicio: 8,
            horaFim: 21,
        });
    });

    it.each([
        ['FILA_ESPERA_PRAZO_MINUTOS', '0'],
        ['FILA_ESPERA_PRAZO_MINUTOS', 'abc'],
        ['FILA_ESPERA_HORA_FIM', '25'],
        ['FILA_ESPERA_HORA_FIM', '8'],
    ])('rejeita %s=%s', (nome, valor) => {
        vi.stubEnv(nome, valor);
        expect(() => getFilaEsperaConfig()).toThrow(nome);
    });

    it('exige YCloud, fluxo interativo e allowlist', () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.stubEnv('FILA_ESPERA_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_PROVIDER', 'ycloud');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_INTERACTIVE_ALLOWLIST', '');
        vi.stubEnv('FILA_ESPERA_ALLOWLIST', '5511999990001');
        expect(isFilaEsperaAtivaPara('5511999990001')).toBe(true);
        expect(isFilaEsperaAtivaPara('5511999990002')).toBe(false);
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'false');
        expect(isFilaEsperaAtivaPara('5511999990001')).toBe(false);
        vi.stubEnv('WHATSAPP_INTERACTIVE_ENABLED', 'true');
        vi.stubEnv('WHATSAPP_PROVIDER', 'evolution');
        expect(isFilaEsperaAtivaPara('5511999990001')).toBe(false);
    });
});
