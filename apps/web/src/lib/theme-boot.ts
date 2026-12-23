export const THEME_KEY = 'd360.tema';

/** Telas da equipe, que seguem o tema escolhido. O que o cliente final vê (cardápio, totem, rastreio) fica sempre claro. A entrada (/login) tem cores próprias. */
export const THEMED = /^\/(app|admin|vendas|conta|dono|entregador|motoboy|mercado-pago)(\/|$)/;

/** Roda antes de a tela aparecer (layout raiz), para o escuro não piscar branco. */
export const THEME_BOOT = `try{if(${THEMED}.test(location.pathname)&&localStorage.getItem('${THEME_KEY}')==='escuro')document.documentElement.dataset.tema='escuro'}catch(e){}`;
