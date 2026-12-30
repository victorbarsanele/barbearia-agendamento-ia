export type IncomingWhatsAppMessageKind =
    | 'text'
    | 'non_text'
    | 'button_reply'
    | 'interactive_reply'
    | 'unknown';

export type WhatsAppInteractiveReplyType = 'button' | 'list';

export interface IncomingWhatsAppInteractiveReply {
    replyType: WhatsAppInteractiveReplyType;
    replyId: string;
    replyTitle: string | null;
}

export interface InteractiveButtons {
    type: 'buttons';
    body: string;
    buttons: Array<{ id: string; title: string }>;
}

export interface InteractiveList {
    type: 'list';
    body: string;
    buttonLabel: string;
    rows: Array<{ id: string; title: string; description?: string }>;
    sectionTitle?: string;
}

export type WhatsAppInteractiveMessage = InteractiveButtons | InteractiveList;

export type ReativacaoButtonAction = 'agendar' | 'optout';

export type LembreteButtonAction =
    | {
          type: 'lembrete';
          action: 'confirmar' | 'remarcar';
          agendamentoId: string;
      }
    | { type: 'lembrete'; action: 'cancelar'; agendamentoId: string };

export interface FilaEsperaButtonAction {
    type: 'fila-espera';
    action: 'quero' | 'nao' | 'sair';
    ofertaId: string;
}

export interface IncomingWhatsAppButtonReply {
    payload: string | null;
    text: string | null;
    contextId: string | null;
    action:
        | ReativacaoButtonAction
        | LembreteButtonAction
        | FilaEsperaButtonAction
        | null;
}

export interface IncomingWhatsAppMessageMedia {
    link: string | null;
    id: string | null;
    sha256: string | null;
    mimeType: string | null;
    filename?: string | null;
    caption?: string | null;
}

export interface IncomingWhatsAppMessage {
    provider: string;
    messageId: string | null;
    phone: string | null;
    alternateUserId: string | null;
    kind: IncomingWhatsAppMessageKind;
    rawType: string | null;
    rawSubtype: string | null;
    text: string | null;
    buttonReply?: IncomingWhatsAppButtonReply | null;
    interactiveReply?: IncomingWhatsAppInteractiveReply | null;
    media?: IncomingWhatsAppMessageMedia | null;
    isGroup: boolean;
    isFromMe: boolean;
}
