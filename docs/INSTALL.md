# Instalación

Este documento explica paso a paso cómo instalar Minecraft Bedrock Server Manager V2 en un PC con Windows mediante el instalador `install.bat`, qué hace exactamente el instalador en cada fase y cómo actuar si algo falla o si ya existe una instalación previa.

## Antes de empezar

- Windows 10 (build 10.0.15063) o superior en 64 bits, o Windows Server 2016 o posterior.
- 4 GB de RAM como mínimo recomendado y espacio en disco suficiente para el servidor, los mundos y las copias de seguridad.
- Conexión a Internet: se usa solo durante la instalación, para descargar el servidor oficial y, si falta, Node.js.
- Durante el proceso, Windows puede pedir confirmación de control de cuentas de usuario (UAC) para crear las reglas de firewall.

## Qué hace el instalador, fase por fase

Al ejecutar `install.bat`, el instalador muestra un plan y avanza por 8 pasos numerados. Todo queda registrado en `logs\install-<fecha>.log`:

1. **Verificación del sistema**: comprueba que el equipo es Windows de 64 bits (el servidor oficial de Mojang lo requiere). Si no lo es, avisa y se detiene con un mensaje claro.
2. **Permisos de administrador**: para crear las reglas de firewall se relanza con elevación UAC. Si cancelas el aviso, la instalación continúa igual (solo el firewall queda pendiente y se puede reaplicar desde el panel).
3. **Node.js si falta**: comprueba si hay Node.js 18 LTS o superior. Si no lo hay, pregunta y descarga e instala el MSI oficial desde nodejs.org.
4. **Consulta de la versión oficial**: obtiene la versión estable vigente de Bedrock Dedicated Server con tres estrategias en cascada: (a) consulta minecraft.net; (b) si la web no responde, comprueba directamente la URL oficial de una versión conocida (a fecha de esta documentación, la 1.26.66.1); (c) si tampoco responde, te deja escribir a mano una versión y la comprueba. También puedes indicar la ruta de un zip oficial que ya hayas descargado.
5. **Plan y confirmación**: muestra el plan completo (versión, carpeta de destino, reglas de firewall que creará) y pide escribir **SI** para confirmar. Si cancelas, no se cambia nada.
6. **Descarga, verificación y extracción**: descarga el zip oficial desde `https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-<VERSION>.zip` (con curl, incluido en Windows 10, o PowerShell como respaldo), lo **conserva en `downloads/`** para futuras reinstalaciones, comprueba que contiene `bedrock_server.exe` y lo extrae en `server/` con robocopy protegiendo `server.properties`, `permissions.json` y `allowlist.json` que ya existieran. Mojang no publica un hash oficial del paquete, por lo que esta comprobación es la verificación disponible y así se documenta.
7. **Configuración y firewall**: prepara la configuración base del panel (`config/panel.json`, estructura de carpetas: `worlds/`, `backups/`, `logs/`, `data/`, `content/` y `downloads/`) ajustando el `server.properties` oficial sin sustituirlo, y crea las dos reglas del firewall privado ("Minecraft Bedrock BDS (UDP-In)" 19132/UDP y "Panel Bedrock Server Manager (TCP-In)" 8788/TCP).
8. **SuperAdmin y diagnóstico**: ofrece crear la cuenta SuperAdmin desde el propio instalador (o podrás crearla después abriendo el panel en ese mismo PC) y ejecuta el diagnóstico final completo (Node.js, carpetas, servidor instalado, firewall y puerto del panel) antes de mostrar el resumen. La ventana **nunca se cierra sola**: siempre espera una tecla y muestra qué hacer si algo falló.

## Si ya tienes una instalación

El instalador detecta una instalación completa (`server\bedrock_server.exe` + `config\panel.json`) y **no la sobrescribe ni repite la descarga**: mundos, copias de seguridad, usuarios y registros se conservan tal cual. En ese caso ofrece un menú con tres opciones:

- **Reparar**: verifica y repone componentes (configuración base, firewall, SuperAdmin si falta) y acaba con el diagnóstico completo.
- **Diagnóstico**: solo comprueba el estado actual.
- **Salir**: no toca nada.

Reejecutar `install.bat` después de una interrupción es seguro: lo ya instalado se detecta y solo se ejecuta lo pendiente (incluido reutilizar el zip ya descargado en `downloads/`).

## Cómo reintentar una instalación fallida

1. Lee el mensaje `[ERROR]` del propio instalador (explica qué pasó y cómo solucionarlo) y el registro técnico completo en `logs\install-<fecha>.log`.
2. Corrige la causa habitual: falta de espacio en disco, antivirus que bloquea la descarga o la extracción, o conexión a Internet interrumpida. Si minecraft.net bloquea la descarga automática, descarga el zip a mano desde https://www.minecraft.net/en-us/download/server/bedrock y vuelve a ejecutar `install.bat` indicando su ruta.
3. Ejecuta de nuevo `install.bat`. El proceso continúa donde se quedó sin dañar lo ya instalado, y el diagnóstico final confirmará lo que quedó pendiente.

Si el problema persiste, consulta [TROUBLESHOOTING.md](TROUBLESHOOTING.md) y revisa la tabla de problemas frecuentes.

## Requisitos resumidos

| Requisito | Valor |
| --- | --- |
| Sistema operativo | Windows 10 15063+ en 64 bits o Windows Server 2016+ |
| Node.js | 18 LTS o superior (se instala automáticamente si falta) |
| RAM | 4 GB mínimo recomendado |
| CPU | Equivalente a Intel i3-3210 o AMD A8-7600 |
| Internet | Solo durante la instalación y las actualizaciones |

Tras instalar, los pasos siguientes son crear la cuenta SuperAdmin, preparar el primer mundo y conectar a los jugadores: ver [NETWORKING.md](NETWORKING.md) y [CONFIGURATION.md](CONFIGURATION.md).
