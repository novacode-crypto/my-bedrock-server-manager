/**
 * auth.js — Login y primera instalación (crear SuperAdmin).
 * La creación inicial solo se acepta desde localhost del PC servidor.
 */
import { api } from '../core/api.js';
import { h, toast, icon } from '../core/ui.js';

function pwStrength(input, wrap) {
  const update = () => {
    const v = input.value;
    let score = 0;
    if (v.length >= 10) score++;
    if (/[a-zA-Z]/.test(v) && /[0-9]/.test(v)) score++;
    if (v.length >= 14 && /[^a-zA-Z0-9]/.test(v)) score++;
    [...wrap.children].forEach((bar, i) => {
      bar.className = i < score ? `on-${score}` : '';
    });
  };
  input.addEventListener('input', update);
}

export async function render() {
  const setup = await api.get('/api/setup/status').catch(() => ({ needed: false, fromLocalhost: false }));

  const card = h('div', { class: 'auth-card' });
  const wrap = h('div', { class: 'auth-wrap' }, card);

  card.appendChild(h('div', { class: 'brand' },
    h('span', { class: 'logo', html: icon('server', 22) }),
    h('div', {}, h('b', {}, 'Minecraft Bedrock Server Manager'), h('span', {}, 'Panel de administración local')),
  ));

  if (setup.needed) {
    const user = h('input', { type: 'text', id: 'su-user', placeholder: 'usuario (ej. papa)', autocomplete: 'username' });
    const pass = h('input', { type: 'password', id: 'su-pass', placeholder: 'Contraseña (10+ caracteres, letras y números)', autocomplete: 'new-password' });
    const bars = h('div', { class: 'pw-strength' }, h('span'), h('span'), h('span'));
    pwStrength(pass, bars);
    card.appendChild(h('h1', {}, 'Bienvenido: crea tu cuenta SuperAdmin'));
    card.appendChild(h('p', { class: 'muted small' },
      'Esta es la cuenta con control total del panel. Solo puedes crearla desde este PC servidor; después podrás crear cuentas MiniAdmin con permisos limitados.'));
    if (!setup.fromLocalhost) {
      card.appendChild(h('div', { class: 'callout warn' }, h('b', {}, 'Abre el panel en el PC servidor'),
        'Por seguridad, la primera cuenta solo se puede crear desde http://localhost:8788 en el propio servidor.'));
    }
    const btn = h('button', { class: 'btn primary lg block' }, 'Crear SuperAdmin');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api.post('/api/setup/superadmin', { username: user.value.trim(), password: pass.value });
        toast('ok', 'SuperAdmin creado', 'Ahora inicia sesión.');
        location.reload();
      } catch (e) {
        toast('bad', 'No se pudo crear la cuenta', e.message + (e.fix ? ' — ' + e.fix : ''));
        btn.disabled = false;
      }
    });
    card.appendChild(h('div', { class: 'field' }, h('label', { for: 'su-user' }, 'Usuario'), user));
    card.appendChild(h('div', { class: 'field' }, h('label', { for: 'su-pass' }, 'Contraseña'), pass, bars, h('span', { class: 'help' }, 'Mínimo 10 caracteres con letras y números. No la compartas.')));
    card.appendChild(btn);
  } else {
    const user = h('input', { type: 'text', id: 'login-user', placeholder: 'Usuario', autocomplete: 'username' });
    const pass = h('input', { type: 'password', id: 'login-pass', placeholder: 'Contraseña', autocomplete: 'current-password' });
    const btn = h('button', { class: 'btn primary lg block' }, 'Iniciar sesión');
    const doLogin = async () => {
      btn.disabled = true;
      try {
        await api.post('/api/auth/login', { username: user.value.trim(), password: pass.value });
        location.reload();
      } catch (e) {
        toast('bad', 'Inicio de sesión fallido', e.message);
        btn.disabled = false;
        pass.value = '';
      }
    };
    btn.addEventListener('click', doLogin);
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
    card.appendChild(h('h1', {}, 'Iniciar sesión'));
    card.appendChild(h('p', { class: 'muted small' }, 'Panel protegido: contraseñas con scrypt, sesiones firmadas y bloqueo tras 5 intentos fallidos.'));
    card.appendChild(h('div', { class: 'field' }, h('label', { for: 'login-user' }, 'Usuario'), user));
    card.appendChild(h('div', { class: 'field' }, h('label', { for: 'login-pass' }, 'Contraseña'), pass));
    card.appendChild(btn);
    card.appendChild(h('p', { class: 'muted small', style: 'margin-top:14px' },
      '¿Contraseña olvidada? Ejecuta en el servidor: ', h('code', {}, 'node backend\\src\\cli.js user password NOMBRE')));
  }
  return wrap;
}
