import { AppError } from '../lib/app-error';

export interface OcupacaoAgenda {
    clienteId: string;
    dataHoraInicio: Date;
    dataHoraFim: Date;
}

export function criarErroDeSobreposicao(mesmoCliente: boolean): AppError {
    return new AppError(
        mesmoCliente
            ? 'Você já tem agendamento nesse horário.'
            : 'Já existe um agendamento nesse horário.',
        409,
        { code: 'CONFLITO_HORARIO' },
    );
}

/** Rejeita o horário se ele cruzar qualquer ocupação já carregada. */
export function validarSobreposicaoEmLista(
    ocupacoes: readonly OcupacaoAgenda[],
    horario: OcupacaoAgenda,
): void {
    const conflitos = ocupacoes.filter(
        ({ dataHoraInicio, dataHoraFim }) =>
            dataHoraInicio < horario.dataHoraFim &&
            dataHoraFim > horario.dataHoraInicio,
    );
    if (conflitos.length > 0) {
        throw criarErroDeSobreposicao(
            conflitos.some(({ clienteId }) => clienteId === horario.clienteId),
        );
    }
}
