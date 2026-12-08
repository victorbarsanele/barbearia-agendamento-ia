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
export const INTERACTIVE_LIST_MAX_ROWS = 10;
export const INTERACTIVE_DIRECT_LIST_MAX_SLOTS = INTERACTIVE_LIST_MAX_ROWS - 1;
export const INTERACTIVE_SLOT_PAGE_SIZE = INTERACTIVE_LIST_MAX_ROWS - 2;
export const INTERACTIVE_PERIOD_TITLES = {
    m: 'Manhã',
    t: 'Tarde',
    n: 'Noite',
} as const;
