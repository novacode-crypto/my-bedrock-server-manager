# Configuración

Este documento describe los archivos y variables de configuración de Minecraft Bedrock Server Manager V2: el archivo `config/panel.json` del panel, las claves de `server.properties` que gestiona el panel y las variables opcionales de `.env.example`.

## config/panel.json

Es el archivo principal del panel, en la carpeta `config/`. Los cambios que haces desde la interfaz (sección Configuración) se guardan aquí, aunque también puede editarse con el panel detenido. Incluye, entre otros, estos ajustes:

| Ajuste | Valor por defecto | Descripción |
| --- | --- | --- |
| Host del panel | `0.0.0.0` | Interfaz de escucha del panel web; con `0.0.0.0` es accesible desde la LAN. |
| Puerto del panel | `8788` | Puerto TCP donde se sirve la interfaz web. |
| Retención de backups | 10 copias por mundo | Cuántas copias se conservan por mundo; las etiquetas Before Update y Recovery no se autoborran (ver [BACKUPS.md](BACKUPS.md)). |
| Auto-recovery | Activado, 3 intentos | Reinicios controlados ante fallos del servidor, con pausa de 30 segundos entre intentos y nunca en bucle infinito. |
| Auto-start | Configurable | Arranque automático del servidor al iniciar el panel. |
| Comandos aprobados de miniadmin | Lista vacía al inicio | Comandos de Bedrock que un miniadmin puede ejecutar en la consola; los define el superadmin (ver [USERS-AND-PERMISSIONS.md](USERS-AND-PERMISSIONS.md)). |

## server.properties gestionados por el panel

El servidor oficial incluye su propio `server.properties` con comentarios, y tanto el instalador como el panel respetan ese archivo. El panel gestiona, entre otras, estas claves:

- `level-name`: nombre del mundo activo.
- `level-seed`: semilla del mundo.
- `gamemode`: modo de juego por defecto del mundo.
- `difficulty`: dificultad del mundo.
- `allow-cheats`: activación de comandos y trucos.
- `max-players`: número máximo de jugadores simultáneos.
- `allow-list`: activa la lista blanca, junto con el archivo `allowlist.json`.
- `server-port`: puerto UDP del juego (19132 por defecto; 19133 en IPv6).
- `view-distance`: distancia de visualización.

Dos advertencias importantes:

- **BDS regenera los comentarios** de `server.properties` al arrancar: no confíes en conservar anotaciones propias dentro de ese archivo.
- **Cambia `server.properties` solo con el servidor detenido.** El panel aplica los cambios con su procedimiento seguro (copia previa, parada, cambio, arranque y verificación de salud); editar a mano mientras el servidor está en marcha puede hacer que el cambio no se aplique o se pierda.

Además, recuerda una limitación de Bedrock: `gamemode` y `difficulty` se fijan al crear el mundo; después en runtime se ajustan con comandos (`/difficulty`, gamemodes y gamerules) y el panel lo explica en su interfaz.

## Variables de .env.example

El archivo `.env.example` contiene solo variables opcionales, todas comentadas; si no existe un archivo `.env`, el panel usa sus valores por defecto:

- `MBS_PANEL_HOST`: interfaz de escucha del panel (por defecto `0.0.0.0`).
- `MBS_PANEL_PORT`: puerto TCP del panel (por defecto `8788`).
- `MBS_LOG_LEVEL`: nivel de detalle de los registros del panel (por defecto `info`).

La clave que protege las sesiones no se define aquí: se genera automáticamente de forma local en `data/secret.key` y no debe copiarse ni compartirse (ver [SECURITY.md](SECURITY.md)).

## Cambiar el puerto del panel

1. Abre el panel y entra en Configuración → Configuración (solo superadmin).
2. Cambia el puerto TCP y guarda.
3. Reinicia el panel para que el cambio surta efecto (ciérralo y vuelve a abrirlo con `start-panel.bat`).

Si cambias el puerto, recuerda que la regla de firewall "Panel Bedrock Server Manager (TCP-In)" creada por el instalador cubre el 8788: ajústala o créala para el nuevo puerto siguiendo [NETWORKING.md](NETWORKING.md).
