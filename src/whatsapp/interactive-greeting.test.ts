import { describe, expect, it } from 'vitest';
import { detectarSaudacaoPura } from './interactive-greeting';
import type { IdentidadeBarbeiro } from '../utils/barbeiro-identidade';

const identidade: IdentidadeBarbeiro = {
    nome: 'Leonardo Almeida',
    nomesAceitos: ['Leonardo Almeida', 'Leonardo', 'Leo'],
};

describe('detectarSaudacaoPura', () => {
    it.each(['oi', 'bom dia', 'boa tarde', 'oi leo', 'opa'])(
        'accepts %s',
        (text) => {
            expect(detectarSaudacaoPura(text, identidade)).toBe(true);
        },
    );

    it.each([
        'oi, quero cortar',
        'oi tem horário amanhã?',
        '?',
        'oi 😀 tudo bem',
        'bom dia, quero marcar',
        'oi 123',
        'leo',
        'bom dia Leonardo Almeida',
    ])('rejects %s', (text) => {
        expect(detectarSaudacaoPura(text, identidade)).toBe(false);
    });

    it('accepts normalized punctuation and accents but tolerates no unknown words', () => {
        expect(detectarSaudacaoPura('ÓLA!!!')).toBe(true);
        expect(detectarSaudacaoPura('oi, LÉO!', identidade)).toBe(true);
        expect(detectarSaudacaoPura('oi leo preço', identidade)).toBe(false);
    });
});
