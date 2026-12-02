import type { IdentidadeBarbeiro } from '../utils/barbeiro-identidade';
import { normalizarSemAcentos } from '../utils/nome-cliente';

const GREETING_PHRASES = new Set([
    'oi',
    'ola',
    'oie',
    'opa',
    'eai',
    'e ai',
    'salve',
    'fala',
    'hey',
    'hello',
    'bom dia',
    'boa tarde',
    'boa noite',
]);

function normalizeWords(value: string): string[] {
    return (
        normalizarSemAcentos(value)
            .toLocaleLowerCase('pt-BR')
            .match(/[\p{L}\p{N}]+/gu) ?? []
    );
}

function removeAlias(words: string[], alias: string[]): string[] | null {
    if (alias.length === 0 || alias.length > words.length) {
        return null;
    }

    for (let start = 0; start <= words.length - alias.length; start += 1) {
        if (alias.every((word, index) => words[start + index] === word)) {
            return [
                ...words.slice(0, start),
                ...words.slice(start + alias.length),
            ];
        }
    }
    return null;
}

export function detectarSaudacaoPura(
    message: string,
    identidade: IdentidadeBarbeiro | null = null,
): boolean {
    const words = normalizeWords(message);
    if (
        words.length === 0 ||
        words.length > 3 ||
        words.some((word) => /\p{N}/u.test(word))
    ) {
        return false;
    }

    if (GREETING_PHRASES.has(words.join(' '))) {
        return true;
    }

    const aliases = (identidade?.nomesAceitos ?? [])
        .map(normalizeWords)
        .filter((alias) => alias.length > 0)
        .sort((left, right) => right.length - left.length);

    return aliases.some((alias) => {
        const remainder = removeAlias(words, alias);
        return remainder !== null && GREETING_PHRASES.has(remainder.join(' '));
    });
}
