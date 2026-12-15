import { normalizarSemAcentos } from '../utils/nome-cliente';
import { somarDiasAChaveData } from '../utils/dia-semana';

/**
 * Detecta, sem Gemini, a pergunta de vaga sem serviço ("tem vaga hj?",
 * "tem horário amanhã?"). Frases com serviço ("tem vaga pra corte?") não casam:
 * seguem para o Gemini. Datas além de hoje e amanhã não são interpretadas.
 */
const PADRAO_PERGUNTA_DE_VAGA =
    /^(?:(?:oi|ola|opa|bom dia|boa tarde|boa noite)\s+)?(?:ainda\s+)?(?:tem|ta tendo|tera|teria|vai ter|existe|ha)\s+(?:alguma\s+)?(?:vaga|vagas|horario|horarios|encaixe|encaixes)(?:\s+livres?)?(?:\s+(hoje|hj|amanha))?(?:\s+ainda)?(?:\s+(?:ai|ae|pra mim|para mim))?$/u;

export interface PerguntaDeVaga {
    /** YYYY-MM-DD, ou null quando o cliente não disse hoje/amanhã. */
    data: string | null;
}

export function detectarPerguntaDeVaga(
    text: string,
    hoje: string,
): PerguntaDeVaga | null {
    const normalizado = normalizarSemAcentos(text)
        .toLocaleLowerCase('pt-BR')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
    const match = PADRAO_PERGUNTA_DE_VAGA.exec(normalizado);
    if (!match) {
        return null;
    }
    const quando = match[1];
    if (quando === 'hoje' || quando === 'hj') {
        return { data: hoje };
    }
    if (quando === 'amanha') {
        return { data: somarDiasAChaveData(hoje, 1) };
    }
    return { data: null };
}
