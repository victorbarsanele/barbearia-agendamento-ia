export interface UsoAgendado {
    id: string;
    numeroNoPacote: number;
}

/**
 * Recalcula os números dos agendamentos quando os usos anteriores mudam,
 * preservando a ordem atual. Ao aumentar, empurra só o necessário; ao diminuir,
 * desce todos pela diferença. Retorna `null` se algum número passar do total.
 */
export function renumerarUsosAgendados(
    usos: UsoAgendado[],
    usosAnterioresAtuais: number,
    novosUsosAnteriores: number,
    quantidadeTotal: number,
): UsoAgendado[] | null {
    const recuo = Math.max(usosAnterioresAtuais - novosUsosAnteriores, 0);
    const ordenados = [...usos].sort(
        (a, b) =>
            a.numeroNoPacote - b.numeroNoPacote || a.id.localeCompare(b.id),
    );
    const renumerados: UsoAgendado[] = [];
    let ultimoNumero = novosUsosAnteriores;

    for (const { id, numeroNoPacote } of ordenados) {
        ultimoNumero = Math.max(numeroNoPacote - recuo, ultimoNumero + 1);
        if (ultimoNumero > quantidadeTotal) {
            return null;
        }
        renumerados.push({ id, numeroNoPacote: ultimoNumero });
    }

    return renumerados;
}
