/**
 * network.js — Guía de conexión LAN: IP, puertos, QR local (sin servicios
 * externos), pasos por plataforma y solución de "Unable to connect".
 */
import { api } from '../core/api.js';
import { h, copyLine, icon, toast } from '../core/ui.js';
import { toSvg } from '../core/qr.js';

export async function render(container) {
  container.innerHTML = '';
  container.appendChild(h('h1', {}, 'Red LAN: cómo conectan los jugadores'));
  const wrap = h('div', { class: 'stack' });
  container.appendChild(wrap);

  const lan = await api.get('/api/system/network');

  // Datos de conexión
  const card = h('div', { class: 'card' });
  wrap.appendChild(card);
  card.appendChild(h('h2', {}, 'Datos de conexión'));
  if (!lan.primary) {
    card.appendChild(h('div', { class: 'callout warn' }, h('b', {}, 'Sin red detectada'),
      'El PC servidor no tiene interfaz local. Conéctalo a la Wi-Fi de casa o por cable y recarga.'));
    return;
  }
  card.appendChild(h('div', { class: 'grid cols-2' },
    h('div', {},
      copyLine(lan.primary, 'Copiar IP'),
      h('div', { class: 'muted small mt' }, `Interfaz: ${lan.ips.map((i) => `${i.address} (${i.iface})`).join(', ')}`),
      copyLine(`${lan.primary}:${lan.bdsPort}`, 'Copiar IP:puerto'),
    ),
    h('div', { style: 'text-align:center' },
      (() => {
        try {
          const wrapQr = h('div');
          wrapQr.innerHTML = toSvg(lan.qrPayload, 5, '#111820', '#ffffff');
          wrapQr.firstChild.style.maxWidth = '180px';
          return wrapQr;
        } catch (e) {
          return h('div', { class: 'muted small' }, 'QR no disponible: ', e.message);
        }
      })(),
      h('div', { class: 'muted small mt' }, 'QR local (sin servicios externos). Si tu versión de Minecraft no acepta enlaces, añade el servidor a mano con los datos de la izquierda.'),
    ),
  ));

  // Pasos por plataforma
  const steps = h('div', { class: 'grid cols-3' });
  wrap.appendChild(steps);
  steps.appendChild(platform('monitor', 'Desde otro PC (Windows)', [
    'Abre Minecraft (misma Wi-Fi o red cableada).',
    'Jugar → Servidores → Añadir servidor.',
    'Nombre: Servidor de casa.',
    `Dirección: ${lan.primary}`,
    `Puerto: ${lan.bdsPort}`,
    'Guarda y entra. El allowlist debe incluir al jugador.',
  ]));
  steps.appendChild(platform('smartphone', 'Desde Android', [
    'Instala Minecraft desde Google Play (fuente oficial).',
    'Jugar → Servidores → Añadir servidor.',
    `Dirección: ${lan.primary} · Puerto: ${lan.bdsPort}`,
    'Asegúrate de estar en la misma Wi-Fi.',
    'Si el allowlist está activo, añade el gamertag en Jugadores.',
  ]));
  steps.appendChild(platform('smartphone', 'Desde iPhone', [
    'Instala Minecraft desde la App Store (fuente oficial).',
    'Jugar → Servidores → Añadir servidor.',
    `Dirección: ${lan.primary} · Puerto: ${lan.bdsPort}`,
    'Misma red Wi-Fi obligatoria (no funciona por datos móviles).',
    'Cuenta Microsoft/Xbox gratuita necesaria.',
  ]));

  // Solución de problemas de conexión
  const tshoot = h('div', { class: 'card' });
  wrap.appendChild(tshoot);
  tshoot.appendChild(h('h2', {}, '«Unable to connect to world»: solución paso a paso'));
  const checks = [
    ['Misma red', 'El jugador debe estar en la misma Wi-Fi/LAN. Los datos móviles no sirven.'],
    ['IP correcta', `Comprueba la IP en ipconfig del PC servidor. Recomendado: IP fija en el router para el servidor.`],
    ['Allowlist', 'Si allow-list=true, el gamertag debe estar en Jugadores → Allowlist.'],
    ['Firewall', 'Las reglas privadas deben existir (Configuración → Firewall). Perfil Privado: la red de casa debe estar marcada como privada.'],
    ['Versión del juego', 'El cliente y el servidor deben ser versiones compatibles; actualiza Minecraft en la tienda oficial.'],
    ['Servidor en línea', 'Mira el Dashboard: debe estar En línea y el puerto 19132/UDP en uso.'],
    ['Cuenta Xbox', 'Los jugadores necesitan cuenta Microsoft/Xbox (gratuita). Sin ella, el cliente no autentica.'],
    ['Router/AP isolation', 'Algunas Wi-Fi de invitados separan dispositivos («AP isolation»): usa la red principal.'],
  ];
  for (const [t, d] of checks) tshoot.appendChild(h('div', { class: 'row', style: 'padding:6px 0;align-items:flex-start' },
    h('span', { class: 'dot ok', style: 'margin-top:6px' }),
    h('div', {}, h('b', {}, t), h('div', { class: 'muted small' }, d))));
  tshoot.appendChild(h('p', { class: 'muted small mt' },
    'Nunca se configura port forwarding ni se expone nada a Internet: el panel y el servidor viven solo en tu LAN.'));

  // Seguridad LAN
  const sec = h('div', { class: 'card' });
  wrap.appendChild(sec);
  sec.appendChild(h('h2', {}, 'Avisos de seguridad'));
  sec.appendChild(h('div', { class: 'callout info' }, h('b', {}, 'Diseñado para tu casa'),
    'Sin port forwarding. Sin exposición a Internet. El panel solo sirve en tu red local y las cuentas están protegidas con hashing scrypt y bloqueo por intentos fallidos.'));
}

function platform(ic, title, steps) {
  return h('div', { class: 'card' },
    h('h3', {}, h('span', { html: icon(ic, 16), style: 'vertical-align:-3px;margin-right:6px' }), title),
    h('ol', { class: 'steps', style: 'font-size:13px' }, steps.map((s) => h('li', {}, s))));
}
