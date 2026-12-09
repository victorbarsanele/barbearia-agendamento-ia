/**
 * Interpretação determinística de datas digitadas no fluxo interativo.
 * Aceita `dd/mm`, `dd/mm/aaaa` (e `aa`), separadores `/`, `-` e `.`, "dia N" e "N".
 * Qualquer outro texto devolve `null` para o chamador seguir ao Gemini.
 */

export type DataDigitadaInterpretada =
    | { tipo: 'data'; data: string }
    | { tipo: 'passado' }
    | { tipo: 'invalida' };

/** Sem ano explícito, datas passadas há até este número de dias contam como "já passou"; antes disso, ano seguinte. */
export const TOLERANCIA_PASSADO_SEM_ANO_DIAS = 31;
const ANOS_PARA_BUSCAR_29_FEV = 8;

const PADRAO_DATA =
    /^(?:(?:quero|pode ser|pode|para|pra|no|em)\s+)*(?:o\s+)?(?:dia\s+)?(\d{1,2})(?:\s*[/.-]\s*(\d{1,2})(?:\s*[/.-]\s*(\d{4}|\d{2}))?)?$/u;

function chave(ano: number, mes: number, dia: number): string {
    return `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

function dataExiste(ano: number, mes: number, dia: number): boolean {
    if (mes < 1 || mes > 12 || dia < 1) {
        return false;
    }
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    return (
        data.getUTCFullYear() === ano &&
        data.getUTCMonth() === mes - 1 &&
        data.getUTCDate() === dia
    );
}

function diasEntre(deChave: string, ateChave: string): number {
    const [a1, m1, d1] = deChave.split('-').map(Number);
    const [a2, m2, d2] = ateChave.split('-').map(Number);
    return Math.round(
        (Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86_400_000,
    );
}

function proximaOcorrenciaDoDia(hoje: string, dia: number): string | null {
    const [anoHoje, mesHoje] = hoje.split('-').map(Number);
    for (let deslocamento = 0; deslocamento < 14; deslocamento += 1) {
        const indice = mesHoje - 1 + deslocamento;
        const ano = anoHoje + Math.floor(indice / 12);
        const mes = (indice % 12) + 1;
        if (!dataExiste(ano, mes, dia)) {
            continue;
        }
        const candidata = chave(ano, mes, dia);
        if (candidata >= hoje) {
            return candidata;
        }
    }
    return null;
}

function primeiroAnoValido(
    anoInicial: number,
    mes: number,
    dia: number,
): number | null {
    for (let ano = anoInicial; ano < anoInicial + ANOS_PARA_BUSCAR_29_FEV; ano += 1) {
        if (dataExiste(ano, mes, dia)) {
            return ano;
        }
    }
    return null;
}

/**
 * @param texto texto bruto do cliente
 * @param hoje data de hoje em Brasília, `YYYY-MM-DD`
 */
export function interpretarDataDigitada(
    texto: string,
    hoje: string,
): DataDigitadaInterpretada | null {
    const limpo = texto
        .trim()
        .toLocaleLowerCase('pt-BR')
        .replace(/[\s.!?,;]+$/u, '');
    const match = PADRAO_DATA.exec(limpo);
    if (!match) {
        return null;
    }

    const dia = Number(match[1]);
    const mesTexto = match[2];
    const anoTexto = match[3];
    const anoHoje = Number(hoje.slice(0, 4));

    if (mesTexto === undefined) {
        if (dia < 1 || dia > 31) {
            return { tipo: 'invalida' };
        }
        const data = proximaOcorrenciaDoDia(hoje, dia);
        return data ? { tipo: 'data', data } : { tipo: 'invalida' };
    }

    const mes = Number(mesTexto);

    if (anoTexto !== undefined) {
        const ano =
            anoTexto.length === 2 ? 2000 + Number(anoTexto) : Number(anoTexto);
        if (!dataExiste(ano, mes, dia)) {
            return { tipo: 'invalida' };
        }
        const data = chave(ano, mes, dia);
        return data < hoje ? { tipo: 'passado' } : { tipo: 'data', data };
    }

    const ano = primeiroAnoValido(anoHoje, mes, dia);
    if (ano === null) {
        return { tipo: 'invalida' };
    }
    const candidata = chave(ano, mes, dia);
    if (candidata >= hoje) {
        return { tipo: 'data', data: candidata };
    }
    if (diasEntre(candidata, hoje) <= TOLERANCIA_PASSADO_SEM_ANO_DIAS) {
        return { tipo: 'passado' };
    }
    const anoSeguinte = primeiroAnoValido(ano + 1, mes, dia);
    return anoSeguinte === null
        ? { tipo: 'invalida' }
        : { tipo: 'data', data: chave(anoSeguinte, mes, dia) };
}
