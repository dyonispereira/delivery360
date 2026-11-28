/**
 * Franquia simulada "Pizza Cerrado": 6 unidades em Mato Grosso, ~3 meses de operação cada.
 * Usa o mesmo simulador da Pizzaria Simulada (pedidos, entregas, equipe, folha e financeiro pelo caminho real).
 * O dono da franquia entra em todas as unidades com o mesmo login e troca de loja no menu.
 */
import type { SimUnit } from './pizzaria';

export const FRANQUIA_EMAIL = 'dono@pizzacerrado.local';

const MONTH_REVENUE = 30; // dias de um "mês" para a meta

/** Do dia 1º de dois meses atrás até hoje (ex.: hoje 28/11 -> 01/09 a 28/11, 89 dias). */
export function franquiaDays(today: string) {
  const [y, m] = today.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 3, 1));
  return Math.round((Date.parse(`${today}T00:00:00Z`) - start.getTime()) / 86_400_000) + 1;
}

type Base = Omit<SimUnit, 'days' | 'revenueTargetCents' | 'ownerEmail' | 'ownerName' | 'randomNames' | 'name' | 'merchantPrefix'> & { monthlyCents: number; label: string };

export const FRANQUIA_UNITS: Base[] = [
  {
    slug: 'pizza-cerrado-cuiaba',
    label: 'Cuiabá',
    city: 'Cuiabá',
    ddd: '65',
    center: [-15.601, -56.0974],
    zones: [['Centro Sul', 600], ['Goiabeiras', 700], ['Jardim das Américas', 800], ['Boa Esperança', 900], ['Coxipó', 1000], ['CPA', 1200]],
    seed: 6501,
    monthlyCents: 11_000_000,
    costScale: 1.2,
    courierWeights: [9, 7, 6, 5, 4, 3, 1.5],
  },
  {
    slug: 'pizza-cerrado-varzea-grande',
    label: 'Várzea Grande',
    city: 'Várzea Grande',
    ddd: '65',
    center: [-15.6467, -56.1325],
    zones: [['Centro', 600], ['Cristo Rei', 700], ['Jardim Glória', 800], ['Água Limpa', 900], ['Mapim', 1100]],
    seed: 6502,
    monthlyCents: 7_000_000,
    costScale: 0.9,
    courierWeights: [8, 6, 5, 3, 1.5],
  },
  {
    slug: 'pizza-cerrado-nova-mutum',
    label: 'Nova Mutum',
    city: 'Nova Mutum',
    ddd: '65',
    center: [-13.8374, -56.0832],
    zones: [['Centro', 500], ['Jardim das Orquídeas', 700], ['Residencial Mutum', 800], ['Industrial', 1000]],
    seed: 6503,
    monthlyCents: 4_000_000,
    costScale: 0.8,
    courierWeights: [6, 4, 2],
  },
  {
    slug: 'pizza-cerrado-lucas-do-rio-verde',
    label: 'Lucas do Rio Verde',
    city: 'Lucas do Rio Verde',
    ddd: '65',
    center: [-13.0502, -55.9108],
    zones: [['Centro', 500], ['Bandeirantes', 700], ['Cidade Nova', 800], ['Parque das Emas', 900], ['Rio Verde', 1000]],
    seed: 6504,
    monthlyCents: 5_500_000,
    costScale: 0.9,
    courierWeights: [7, 5, 4, 2],
  },
  {
    slug: 'pizza-cerrado-sorriso',
    label: 'Sorriso',
    city: 'Sorriso',
    ddd: '66',
    center: [-12.5453, -55.7114],
    zones: [['Centro', 500], ['Bela Vista', 700], ['Jardim Primavera', 800], ['São Domingos', 900], ['Industrial', 1100]],
    seed: 6605,
    monthlyCents: 6_000_000,
    costScale: 0.95,
    courierWeights: [6, 6, 4, 1.5],
  },
  {
    slug: 'pizza-cerrado-sinop',
    label: 'Sinop',
    city: 'Sinop',
    ddd: '66',
    center: [-11.8642, -55.5093],
    zones: [['Centro', 600], ['Jardim Botânico', 700], ['Setor Residencial Sul', 800], ['Jardim Imperial', 900], ['Aquarela das Artes', 1000]],
    seed: 6606,
    monthlyCents: 7_500_000,
    costScale: 1,
    courierWeights: [8, 6, 5, 4, 2],
  },
];

/** Configuração completa de uma unidade para o simulador. */
export function franquiaUnit(base: Base, today: string): Partial<SimUnit> {
  const days = franquiaDays(today);
  const { monthlyCents, label, ...rest } = base;
  return {
    ...rest,
    name: `Pizza Cerrado ${label}`,
    days,
    revenueTargetCents: Math.round((monthlyCents * days) / MONTH_REVENUE),
    ownerEmail: FRANQUIA_EMAIL,
    ownerName: 'Franqueadora Pizza Cerrado',
    randomNames: true,
    merchantPrefix: base.slug,
  };
}
