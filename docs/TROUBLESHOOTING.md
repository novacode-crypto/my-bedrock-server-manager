# Solución de problemas

Este documento reúne los problemas más frecuentes de Minecraft Bedrock Server Manager V2 con su causa probable y su solución. Si un problema no aparece aquí, revisa los logs y el Health Score, que se explican al final.

## Tabla rápida de problemas

| Problema | Causa probable | Solución |
| --- | --- | --- |
| `start-all.bat` se queda en "Esperando..." y no arranca nada | El puerto del panel está ocupado (otra instancia vieja) o el panel falla al boot | Ejecuta `start-panel.bat` solo: ahora muestra el error real leyendo `logs\panel\panel-run.log`. Si el puerto 8788 está ocupado, cambia `panel.port` en `config\panel.json`. |
| Cerré la ventana de `start-all.bat` y "se apagó todo" | Comportamiento antiguo (procesos atados a la consola); ya corregido | Con la versión actual, el panel y el servidor corren como procesos independientes: cierra la ventana sin miedo. Verifica con `status.bat`. |
| El servidor Bedrock aparece "EN LÍNEA (arrancado fuera del panel)" | Bedrock quedó en marcha de una sesión anterior (panel cerrado a la fuerza) | Pulsa "Iniciar servidor" o "Reiniciar" en el panel: cierra el proceso huérfano y toma el control automáticamente. |
| No puedo detener el servidor y el panel no está en marcha | Sin panel no hay stdin para el "stop" limpio | `stop-server.bat` lo fuerza y te avisa de que los últimos cambios sin guardar pueden perderse; para cierres limpios, arranca el panel primero. |
| "Unable to connect to world" al entrar | Red, IP, puerto, firewall o allowlist | Sigue la checklist completa más abajo. |
| El servidor no arranca | Puerto UDP ocupado, antivirus o permisos | Revisa `logs/bds/`; cierra el programa que usa el puerto 19132; añade una exclusión del antivirus para la carpeta `server/`; usa un usuario con permisos de escritura. |
| El panel no abre en el navegador | Panel detenido, puerto 8788 ocupado o firewall | Ejecuta `start-panel.bat`; comprueba la regla "Panel Bedrock Server Manager (TCP-In)"; revisa `logs/panel/`. |
| Los jugadores no ven el servidor en la lista | Un servidor dedicado no aparece en la lista de partidas locales | Añádelo manualmente en Jugar → Servidores con la IP y el puerto 19132 (ver [NETWORKING.md](NETWORKING.md)). |
| Entradas de jugadores bloqueadas | `allow-list` activado sin incluir al jugador | Añade al jugador a la allowlist o desactiva la lista; el panel gestiona el archivo `allowlist.json`. |
| Add-on incompatible | Pack de otra versión o plataforma | Mira el estado de compatibilidad (rojo) y retira el pack del mundo; el panel marca cada pack con colores. |
| El juego va lento o se arrastran los chunks | Poca RAM (menos de 4 GB) o exceso de jugadores | Cierra otros programas, reduce `view-distance` o `max-players` con el servidor detenido. |
| El servidor se cierra solo una y otra vez | Crash repetido del BDS | Auto-recovery y modo seguro: ver la sección siguiente. |
| install.bat se queja de la versión o de la descarga | minecraft.net bloquea la consulta automática o no hay Internet | El instalador reintenta con una versión conocida y te deja escribir la versión o la ruta de un zip descargado a mano; el zip se reutiliza desde `downloads/`. Detalles en [INSTALL.md](INSTALL.md). |
| Iconos de salud en amarillo o rojo | Avisos o fallos críticos | Consulta la explicación del Health Score más abajo. |

## "Unable to connect to world": checklist completa

1. Servidor encendido (botón de estado del panel o Health Score en verde).
2. Jugador en la misma red Wi-Fi que el PC servidor, sin datos móviles.
3. IP correcta y vigente del servidor (verifícala con `ipconfig`; usa IP fija para evitar cambios).
4. Puerto 19132 UDP, no 8788 (ese es el panel, por TCP, y no sirve para jugar).
5. Reglas de firewall creadas (instalador o "Aplicar reglas" en Configuración → Firewall). Si usas simplewall u otro firewall externo: sus filtros son independientes, marca bedrock_server.exe y node.exe como permitidos en su lista.
6. Si `allow-list` está activado, el jugador debe estar en la allowlist.
7. Versión del cliente compatible con la versión del servidor.
8. Aislamiento de dispositivos del router (AP/client isolation) desactivado.
9. Reinicia el juego y, si persiste, reinicia el servidor desde el panel. Más contexto de red en [NETWORKING.md](NETWORKING.md).

## Crash repetido: auto-recovery y modo seguro

- **Auto-recovery**: el panel intenta reinicios controlados con un límite configurable (por defecto 3 intentos con pausa de 30 segundos). Nunca entra en bucle infinito: si se agotan los intentos, deja el servidor detenido con un diagnóstico y una notificación.
- **Modo seguro (manual)**: el flujo es diagnóstico → desactivar el contenido problemático (con confirmación) → restaurar el último estado bueno (siempre con confirmación explícita) → reiniciar.

Si el crash empezó tras una actualización, la copia "Before Update" conservada permite volver al estado anterior: ver [UPDATES.md](UPDATES.md).

## Dónde mirar los logs

| Carpeta | Contenido |
| --- | --- |
| `logs/panel/` | Actividad y errores del panel: instalación, API, acciones de usuarios. |
| `logs/bds/` | Salida del servidor de Minecraft: chat, comandos y errores de BDS. |
| `logs/crashes/` | Volcados y detalles de las caídas del servidor. |

Los registros de auditoría de acciones administrativas viven aparte, en `data/audit/` (ver [SECURITY.md](SECURITY.md)).

## Health Score del panel

El panel resume el estado del sistema con un indicador de color:

- **Verde**: todo correcto; el panel y el servidor operan con normalidad.
- **Amarillo**: avisos que no impiden jugar, como un complemento con dependencia faltante o métricas no disponibles.
- **Rojo**: problema crítico que requiere atención, como el servidor detenido tras agotar los reintentos del auto-recovery o un fallo grave al arrancar el mundo activo.

Ante un rojo, empieza por los logs y por el diagnóstico del panel; ante un amarillo, revisa los avisos concretos que el panel muestra junto al indicador.
