# Red y conexión de jugadores

Este documento explica cómo preparar la red local para que los jugadores conecten al servidor de Minecraft Bedrock desde PC, Android e iPhone, cómo funcionan los puertos y el firewall, y cómo resolver el error "Unable to connect to world".

## Cómo funciona la red

El producto está diseñado para funcionar **solo en red local** (LAN o Wi-Fi doméstica): no se configura port forwarding en el router y el panel nunca debe exponerse a Internet.

| Servicio | Protocolo y puerto | Uso |
| --- | --- | --- |
| Panel web | TCP 8788 | Interfaz de administración en el navegador. |
| Servidor Bedrock (BDS) | UDP 19132 | Puerto estándar de Mojang para IPv4; es el que usan los jugadores. |
| Servidor Bedrock (BDS, IPv6) | UDP 19133 | Puerto estándar para redes IPv6. |

## Encontrar la IP del PC servidor

1. En el PC servidor, abre el Símbolo del sistema y ejecuta `ipconfig`.
2. Localiza el adaptador activo (Wi-Fi o Ethernet) y anota su **Dirección IPv4** (por ejemplo, 192.168.1.50).
3. Esa dirección es la que los jugadores escribirán para conectar.

**Usa una IP fija.** Si el router reparte direcciones dinámicas, la IP del servidor puede cambiar y los jugadores tendrían que reconfigurar cada vez. Asigna una reserva DHCP para ese PC desde el router, o configura una IP fija en Windows siguiendo la documentación de Microsoft.

## Firewall de Windows

El instalador (install.bat) y el botón "Aplicar reglas" del panel (Configuración → Firewall) crean estas reglas entrantes:

- "Minecraft Bedrock BDS (UDP-In)": el puerto UDP real de server.properties (19132 por defecto).
- "Minecraft Bedrock BDS Rango UDP (In)": UDP 19132-19160, para todas las instancias extra.
- "Panel Bedrock Server Manager (TCP-In)": el puerto TCP del panel leído de config/panel.json (8788 por defecto).

Las reglas valen para TODOS los perfiles de red pero su origen queda limitado a la **subred local** (localsubnet): nada se abre a Internet. Aun así conviene tener la red de casa marcada como red privada. Si cambias el puerto del panel, la regla se ajusta sola al reaplicarla.

**Firewalls externos (simplewall y similares):** estos programas filtran por su cuenta, APARTE de Windows Firewall. Aunque las reglas anteriores existan, si simplewall está activo bloqueará bedrock_server.exe y node.exe mientras no los marques como permitidos en su lista (checkbox verde + botón Aplicar). El panel detecta simplewall y avisa en Salud y diagnóstico y en Configuración → Firewall.

## Conectar desde cada dispositivo

En todos los casos, el dispositivo del jugador debe estar en la **misma red Wi-Fi o red local** que el PC servidor.

### PC (Minecraft Bedrock para Windows)

1. Abre Minecraft y entra en Jugar → **Servidores**.
2. Pulsa **Añadir servidor**, escribe un nombre, la IP del PC servidor y el puerto **19132**.
3. Guarda y entra en el servidor.

### Android (Minecraft de la Play Store)

1. Instala Minecraft desde la **Play Store oficial** (no versiones alternativas ni modificadas).
2. Entra en Jugar → **Servidores** → Añadir servidor y añade la IP y el puerto igual que en PC.

### iPhone / iPad (Minecraft del App Store)

1. Instala Minecraft desde el **App Store oficial**.
2. Entra en Jugar → **Servidores** → Añadir servidor y añade la IP y el puerto igual que en PC.

### QR local

El panel genera un código QR local con los datos de conexión del servidor (dirección y puerto). Un jugador puede escanearlo con el móvil para obtener la IP y el puerto rápidamente, y escribirlos en el formulario "Añadir servidor" de Minecraft.

## Solución: "Unable to connect to world"

Si un jugador recibe "Unable to connect to world", revisa esta lista en orden:

1. El servidor está encendido (botón de estado o Health Score en verde del panel).
2. El jugador está en la misma red Wi-Fi que el servidor, sin datos móviles; las redes de invitados cuentan como otra red distinta.
3. La IP del servidor es correcta y sigue vigente (verifícala con `ipconfig`; si el PC cambió de IP, actualízala en los clientes).
4. El puerto del juego es **19132 UDP**; el 8788 es del panel (TCP) y no sirve para jugar.
5. Existen las reglas de firewall del instalador (o pulsaste "Aplicar reglas" en Configuración → Firewall); si usas simplewall u otro firewall externo, bedrock_server.exe y node.exe están permitidos ahí.
6. Si la allowlist está activada, el jugador debe estar incluido en ella (ver [TROUBLESHOOTING.md](TROUBLESHOOTING.md)).
7. La versión del cliente de Minecraft es compatible con la versión del servidor.
8. El router no tiene activado el aislamiento de dispositivos (AP/client isolation).
9. Reinicia el juego y, si el problema persiste, reinicia el servidor desde el panel.

## Avisos importantes

- **Sin port forwarding**: no abras los puertos del juego hacia Internet en el router. El producto está pensado para la LAN doméstica y no automatiza la exposición pública, que exigiría medidas de seguridad adicionales fuera del alcance de este producto.
- **No expongas el panel a Internet**: el panel controla el servidor completo (mundos, backups, consola y configuración), así que debe permanecer en la red local. Revisa [SECURITY.md](SECURITY.md) para conocer las protecciones incluidas.
