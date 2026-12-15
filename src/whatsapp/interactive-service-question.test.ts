import { describe, expect, it } from 'vitest';
import {
    extrairDataPedida,
    respostaPerguntaQualServico,
} from './interactive-service-question';

// 15/12/2026 é terça-feira.
const HOJE = '2026-12-15';

describe('respostaPerguntaQualServico', () => {
    it.each([
        'Para verificar a disponibilidade, por favor, me informe qual serviço você deseja realizar hoje?',
        'Para que eu possa verificar a disponibilidade, qual serviço você deseja realizar?',
        'Qual serviço você gostaria de realizar hoje? Assim posso verificar.',
        'Qual é o serviço desejado?',
    ])('reconhece: %s', (resposta) => {
        expect(respostaPerguntaQualServico(resposta, 'tem vaga?')).toBe(true);
    });

    it.each([
        ['O corte custa R$ 40. Qual serviço você deseja?', 'quanto é o corte?'],
        ['Qual serviço você quer remarcar?', 'preciso mudar'],
        ['Qual serviço você deseja?', 'quero cancelar'],
        ['Qual serviço incluir no pacote?', 'quero um pacote'],
        ['Temos vaga às 18h para o corte.', 'tem vaga?'],
    ])('não reconhece: %s', (resposta, mensagem) => {
        expect(respostaPerguntaQualServico(resposta, mensagem)).toBe(false);
    });
});

describe('extrairDataPedida', () => {
    it.each([
        ['tem vaga hj?', '2026-12-15'],
        ['tem vaga amanhã?', '2026-12-16'],
        ['e depois de amanhã?', '2026-12-17'],
        ['tem vaga sexta?', '2026-12-18'],
        ['sábado tem horário?', '2026-12-19'],
        ['segunda-feira tem?', '2026-12-21'],
        ['tem vaga terça?', '2026-12-15'],
        ['tem vaga?', null],
        ['tem vaga sexta ou sábado?', null],
        ['sexta que vem tem vaga?', null],
    ])('%s', (texto, data) => {
        expect(extrairDataPedida(texto, HOJE)).toBe(data);
    });
});
