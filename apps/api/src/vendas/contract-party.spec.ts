import { checkCompanyOwner, contractPartyProblems, formatCnpj, isValidBrPhone, isValidCnpj, normalizeCnpj } from '@delivery360/shared';

const cpf = '52998224725'; // visível na Receita: ***982247**

describe('CNPJ', () => {
  it('confere os dígitos verificadores, inclusive no CNPJ com letras', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-80')).toBe(false);
    expect(isValidCnpj('11111111111111')).toBe(false);
    expect(isValidCnpj('1122233300018')).toBe(false);
    expect(isValidCnpj('12.abc.345/01de-35')).toBe(true); // exemplo da Receita
    expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
  });
  it('máscara enquanto digita', () => {
    expect(formatCnpj('112223330001')).toBe('11.222.333/0001');
    expect(formatCnpj('11222333000181999')).toBe('11.222.333/0001-81');
    expect(normalizeCnpj('12.abc.345/01de-35')).toBe('12ABC34501DE35');
  });
});

describe('dados do contrato', () => {
  const ok = {
    legalName: 'Cantina LTDA', cnpj: '11.222.333/0001-81', address: 'Rua A, 1', responsibleName: 'Ana Souza',
    responsibleCpf: '529.982.247-25', responsibleEmail: 'ana@cantina.com.br', responsiblePhone: '(65) 99999-1234', password: 'senha-123',
  };
  it('só passa com tudo certo; sem e-mail ou telefone não conclui', () => {
    expect(contractPartyProblems(ok)).toEqual({});
    expect(contractPartyProblems({ ...ok, responsibleEmail: ' ', responsiblePhone: '' })).toEqual({
      responsibleEmail: 'Informe o e-mail do cliente.', responsiblePhone: 'Informe o WhatsApp do cliente.',
    });
    expect(Object.keys(contractPartyProblems({ ...ok, cnpj: '11222333000180', responsibleCpf: '12345678900' }))).toEqual(['cnpj', 'responsibleCpf']);
  });
  it('telefone com DDD', () => {
    expect(isValidBrPhone('+55 65 99358-6093')).toBe(true);
    expect(isValidBrPhone('6533224455')).toBe(true);
    expect(isValidBrPhone('993586093')).toBe(false);
    expect(isValidBrPhone('65999999999')).toBe(false);
    expect(isValidBrPhone('65893586093')).toBe(false);
  });
});

describe('CPF é do dono do CNPJ?', () => {
  const partner = (cnpj_cpf_do_socio: string | null, cpf_representante_legal = '***000000**') => ({ nome_socio: 'ANA SOUZA', cnpj_cpf_do_socio, cpf_representante_legal });
  const check = (record: object, name = 'Ana Souza') => checkCompanyOwner(record, cpf, name).status;

  it('sócio, administrador ou representante confere pelos números visíveis', () => {
    expect(check({ qsa: [partner('***111111**'), partner('***982247**')] })).toBe('MATCH');
    expect(check({ qsa: [partner('11222333000181', '***982247**')] })).toBe('MATCH');
  });
  it('CPF de outra pessoa trava e mostra quem está na Receita', () => {
    const r = checkCompanyOwner({ qsa: [partner('***111111**')] }, cpf, 'Ana');
    expect(r).toMatchObject({ status: 'MISMATCH' });
    expect(r.message).toContain('ANA SOUZA');
  });
  it('sócio que é outra empresa sem representante, ou empresa sem sócios: não dá para saber', () => {
    expect(check({ qsa: [partner('***111111**'), partner('11222333000181')] })).toBe('UNKNOWN');
    expect(check({ razao_social: 'ASSOCIACAO DO BAIRRO', qsa: [] })).toBe('UNKNOWN');
    expect(check({ razao_social: 'ANA SOUZA' })).toBe('UNKNOWN');
  });
  it('MEI: CPF na razão social antiga; nome completo do titular na atual', () => {
    expect(check({ razao_social: `ANA SOUZA ${cpf}`, qsa: [] })).toBe('MATCH');
    expect(check({ razao_social: 'ANA SOUZA 12345678909', qsa: [] })).toBe('MISMATCH');
    const mei = { razao_social: '11.222.333 ANA PAULA DE SOUZA', qsa: null };
    expect(check(mei, 'Ana Souza')).toBe('MATCH');
    expect(check(mei, 'ana')).toBe('MISMATCH');
    expect(check(mei, 'João Souza')).toBe('MISMATCH');
  });
});
