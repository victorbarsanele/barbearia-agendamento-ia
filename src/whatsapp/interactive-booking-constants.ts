export const INTERACTIVE_DAY_LIST_BUTTON = 'Ver dias';
export const INTERACTIVE_DAY_LIST_SECTION = 'Próximos dias';
export const INTERACTIVE_STALE_DAY_TEXT =
    'Esse dia não tem mais horários livres.';
export const INTERACTIVE_STALE_SLOT_TEXT =
    'Esse horário acabou de ser reservado.';
export const INTERACTIVE_SLOT_UNAVAILABLE_TEXT =
    'Esse horário não está mais disponível.';
export const INTERACTIVE_SLOT_VALIDATION_FAILED_TEXT =
    'Não consegui confirmar esse horário agora. Tente de novo em instantes ou escreva o que você precisa.';
export const INTERACTIVE_SLOT_LOAD_FAILED_TEXT =
    'Não consegui consultar os horários agora. Tente de novo em instantes ou escreva o que você precisa.';
export const INTERACTIVE_NO_AVAILABLE_DAYS_TEXT =
    'No momento não encontrei dias com horários disponíveis para esse serviço.';
export const INTERACTIVE_SLOT_LIST_BUTTON = 'Ver horários';
export const INTERACTIVE_SLOT_LIST_SECTION = 'Horários disponíveis';
export const INTERACTIVE_SLOT_LIST_PROMPT = 'Escolha um horário para';
export const INTERACTIVE_PERIOD_LIST_PROMPT = 'Escolha um período para';
export const INTERACTIVE_MORE_SLOTS_TITLE = 'Mais horários';
export const INTERACTIVE_OTHER_DAY_TITLE = 'Outro dia';
export const INTERACTIVE_OTHER_DAY_DESCRIPTION = 'Escolha outro dia';
export const INTERACTIVE_MORE_DAYS_TITLE = 'Mais dias';
export const INTERACTIVE_ASK_DATE_TEXT =
    'Digite a data que você quer, por exemplo 23/12 ou "dia 23".';
export const INTERACTIVE_INVALID_DATE_TEXT =
    'Essa data não existe. Digite uma data válida, por exemplo 23/12 ou "dia 23".';
export const INTERACTIVE_PAST_DATE_TEXT =
    'Essa data já passou. Digite uma data a partir de hoje, por exemplo 23/12.';
export const INTERACTIVE_NO_MORE_DAYS_TEXT =
    'Não há mais dias com horários disponíveis depois desses.';
export const INTERACTIVE_LIST_MAX_ROWS = 10;
/** Dias pedidos por página: 9 cabem sem "Mais dias"; o 10º indica que há mais. */
export const INTERACTIVE_DAY_LOOKAHEAD = INTERACTIVE_LIST_MAX_ROWS;
export const INTERACTIVE_DIRECT_LIST_MAX_DAYS = INTERACTIVE_LIST_MAX_ROWS - 1;
export const INTERACTIVE_DAY_PAGE_SIZE = INTERACTIVE_LIST_MAX_ROWS - 2;
export const INTERACTIVE_NEAREST_DAYS_LIMIT = 3;
export const INTERACTIVE_DIRECT_LIST_MAX_SLOTS = INTERACTIVE_LIST_MAX_ROWS - 1;
export const INTERACTIVE_SLOT_PAGE_SIZE = INTERACTIVE_LIST_MAX_ROWS - 2;
export const INTERACTIVE_PERIOD_TITLES = {
    m: 'Manhã',
    t: 'Tarde',
    n: 'Noite',
} as const;
export const MY_APPOINTMENTS_LIST_BUTTON = 'Ver horários';
export const MY_APPOINTMENTS_LIST_SECTION = 'Seus horários';
export const MY_APPOINTMENTS_LIST_PROMPT =
    'Você tem mais de um horário agendado. Escolha um:';
export const MY_APPOINTMENTS_EMPTY_TEXT = 'Você não tem horários agendados.';
export const MY_APPOINTMENTS_STALE_TEXT =
    'Esse agendamento mudou ou não está mais ativo.';
export const MY_APPOINTMENTS_LOAD_FAILED_TEXT =
    'Não consegui consultar seus horários agora. Tente de novo em instantes ou escreva o que você precisa.';
export const MY_APPOINTMENTS_CANCEL_FAILED_TEXT =
    'Não consegui desmarcar agora. Tente de novo em instantes ou escreva o que você precisa.';
export const MY_APPOINTMENTS_CANCEL_TITLE = 'Desmarcar';
export const MY_APPOINTMENTS_CONFIRM_TITLE = 'Sim, desmarcar';
export const MY_APPOINTMENTS_KEEP_TITLE = 'Manter horário';
export const MY_APPOINTMENTS_BOOK_TITLE = 'Agendar';
export const RESCHEDULE_TITLE = 'Reagendar';
export const RESCHEDULE_CONFIRM_TITLE = 'Confirmar troca';
export const RESCHEDULE_OTHER_SLOT_TITLE = 'Outro horário';
export const RESCHEDULE_FAILED_TEXT =
    'Não consegui trocar o horário agora. Tente de novo em instantes ou escreva o que você precisa.';
export const RESCHEDULE_REFUSED_TEXT =
    'Esse novo horário não está mais disponível. Seu horário atual continua valendo.';
/** Título no limite de 24 caracteres do WhatsApp. */
export const WAITLIST_ROW_TITLE = 'Entrar na fila de espera';
export const WAITLIST_ROW_DESCRIPTION =
    'Avisamos se abrir vaga em um dia lotado';
export const WAITLIST_DAYS_PROMPT =
    'Qual dia você queria? Se abrir vaga, avisamos por aqui.';
export const WAITLIST_DAYS_BUTTON = 'Ver dias lotados';
export const WAITLIST_DAYS_SECTION = 'Dias lotados';
export const WAITLIST_PERIOD_BUTTON = 'Escolher período';
export const WAITLIST_PERIOD_SECTION = 'Período';
export const WAITLIST_ANY_PERIOD_TITLE = 'Qualquer horário';
export const WAITLIST_JOIN_TITLE = 'Entrar na fila';
export const WAITLIST_OTHER_DAYS_TITLE = 'Ver outros dias';
export const WAITLIST_LEAVE_TITLE = 'Sair da fila';
export const WAITLIST_ASK_NAME_TEXT =
    'Para entrar na fila, me diga seu nome completo.';
export const WAITLIST_LIMIT_TEXT =
    'Você já está em 3 filas de espera, o máximo por cliente. Saia de uma delas para entrar em outra.';
export const WAITLIST_LEFT_TEXT = 'Pronto, você saiu da fila de espera.';
export const WAITLIST_NOT_IN_QUEUE_TEXT =
    'Você não está mais nessa fila de espera.';
export const WAITLIST_UNAVAILABLE_TEXT =
    "Essa opção da fila de espera não está mais disponível. Escreva o que você precisa ou mande 'oi' para ver o menu.";
export const WAITLIST_SLOT_TAKEN_TEXT =
    'Essa vaga acabou de ser preenchida. Você continua na fila de espera desse dia, e avisamos se abrir outra.';
export const WAITLIST_FAILED_TEXT =
    'Não consegui concluir agora. Tente de novo em instantes ou escreva o que você precisa.';
