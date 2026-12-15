import { describe, expect, it } from 'vitest';
import { detectarPerguntaDeVaga } from './interactive-availability';

const HOJE = '2026-12-15';

describe('detectarPerguntaDeVaga', () => {
    it.each([
        ['tem vaga hj?', '2026-12-15'],
        ['Tem vaga hoje', '2026-12-15'],
        ['tem horário amanhã?', '2026-12-16'],
        ['Ainda tem vaga hoje?', '2026-12-15'],
        ['Boa tarde tem vaga hj', '2026-12-15'],
        ['tem vaga?', null],
        ['tem vagas', null],
        ['tem encaixe', null],
        ['tem horario livre ai?', null],
    ])('%s', (texto, data) => {
        expect(detectarPerguntaDeVaga(texto, HOJE)).toEqual({ data });
    });

    it.each([
        'tem vaga pra corte hoje?',
        'tem vaga pra barba',
        'tem vaga sexta?',
        'quero marcar',
        'quanto custa o corte?',
        'tem vaga hoje às 18h?',
        'oi',
        '',
    ])('não casa: %s', (texto) => {
        expect(detectarPerguntaDeVaga(texto, HOJE)).toBeNull();
    });
});
