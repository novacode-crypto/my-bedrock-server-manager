# Arquitectura

Este documento describe la arquitectura técnica real de Minecraft Bedrock Server Manager V2: componentes, servicios, persistencia y decisiones de diseño, para quien quiera entender cómo funciona por dentro.

## Principio general

Todo el producto es **Node.js sin dependencias externas**: el backend no usa ningún paquete npm (cero `node_modules`) y la interfaz es una **SPA estática sin framework ni CDN**, servida por el propio backend. Un solo proceso Node atiende la API, sirve la interfaz y supervisa el servidor de Minecraft.

## Diagrama general

```text
+-------------------+          +------------------------------+
|  Navegadores LAN  |          |   bedrock_server.exe (BDS)   |
|  frontend SPA     |<-- SSE --|   UDP 19132 / 19133          |
+---------+---------+          +---------------^--------------+
          |                                    |
          | HTTP (TCP 8788)                    |  stdin / stdout
          v                                    |
+---------+------------------------------------+--------------+
|            backend/src  (Node.js, sin dependencias externas)|
|                                                             |
|  API HTTP: sesiones, CSRF, rate limiting, RBAC y validación |
|                                                             |
|  Servicios:                                                 |
|    auth    worlds    backups    content    health    updates|
|    audit    bds process manager                             |
|                                                             |
|  Flujo de consola: navegador -> API validada -> stdin de BDS|
+---------+---------------------------------------------------+
          |
          v
+---------+---------------------------------------------------+
|  Persistencia local (sin base de datos externa)             |
|    worlds/  (+ junctions NTFS en server/worlds)             |
|    backups/ (zip + index.json)     data/ (usuarios,         |
|    sesiones, auditoría JSONL, secret.key, miniaturas)       |
|    config/   content/   logs/   downloads/                  |
+-------------------------------------------------------------+
```

## Servicios del backend

| Servicio | Responsabilidad |
| --- | --- |
| bds process manager | Arranca, detiene y supervisa `bedrock_server.exe`; envía comandos por stdin y lee su salida. |
| worlds | Crear mundos (al momento o como borrador), activarlos con el procedimiento seguro y administrar el almacén `worlds/` con junctions. |
| backups | Crear, verificar (CRC32 y presencia de `level.dat`), restaurar, exportar y aplicar la retención. |
| content | Importar .mcaddon/.mcpack, instalar packs y asociarlos a mundos; estados de compatibilidad. |
| health | Health Score, métricas reales de CPU/RAM por PID y diagnóstico del sistema. |
| updates | Consulta de la versión oficial, flujo de actualización protegido y vía offline con zip manual. |
| auth | Usuarios, roles, sesiones y contraseñas con scrypt. |
| audit | Registro JSONL diario de acciones en `data/audit/`. |

## Mundos y junctions NTFS

BDS solo lee mundos desde su carpeta `server/worlds`. El panel almacena los mundos en `worlds/<nombre>/` (almacén canónico, fuera de `server/`) y crea por cada mundo un **junction NTFS** en `server/worlds/<nombre>` con `mklink /J`, que no requiere permisos de administrador. Así, backups y restauraciones trabajan sobre el almacén canónico, y la activación de un mundo escribe `level-name=<nombre>` en `server.properties` con el procedimiento seguro (copia previa, parada, cambio, arranque y verificación).

## Flujo de un comando de consola

1. El usuario escribe el comando en la consola web del navegador.
2. El navegador lo envía a la API HTTP, que valida sesión, token CSRF, rol y permisos (incluida la lista de comandos aprobados para miniadmin) y el contenido del comando.
3. El bds process manager escribe el comando en el **stdin del proceso BDS**.
4. BDS ejecuta el comando de Minecraft y responde por su salida estándar.
5. El backend difunde la respuesta al navegador por **SSE (Server-Sent Events)**, mecanismo nativo sin WebSocket ni librerías externas.

El navegador jamás ejecuta comandos del sistema operativo: la única vía posible es el stdin del proceso de Minecraft (los detalles de seguridad están en [SECURITY.md](SECURITY.md)). La consola añade historial, filtros por nivel, búsqueda y autoscroll.

## Métricas honestas

La CPU y la RAM del proceso BDS se muestrean de verdad por PID (con PowerShell en Windows y `/proc` en Linux). Si el muestreo no está disponible, el panel muestra "n/d" en lugar de inventar un número.

## Separación de capas

- **UI**: `frontend/`, SPA estática sin framework ni CDN.
- **API**: HTTP con validación, sesiones, CSRF, rate limiting y RBAC.
- **Servicios**: lógica de dominio en `backend/src`, un servicio por área.
- **Persistencia**: archivos locales (JSON, JSONL, zip) en las carpetas del proyecto, sin base de datos externa.

## Decisiones de diseño

- **Cero dependencias npm**: sin `node_modules` hay menos superficie de ataque y el código es fácil de auditar.
- **Offline-first**: tras instalar, todo funciona en local; Internet solo se usa para consultar la versión oficial y actualizar.
- **El servidor oficial no se toca a mano**: BDS vive en `server/` sin modificaciones; el panel lo controla por stdin/stdout y conserva los archivos oficiales, incluido el `server.properties` original con sus comentarios.
- **Honestidad ante las limitaciones de BDS**: sin API de capturas de pantalla, sin RCON y sin lista de baneos nativa; el panel lo documenta y ofrece alternativas reales en lugar de fingir funciones.
- **Cifrado local y mínimo**: contraseñas con scrypt y sal, y clave de sesiones generada en `data/secret.key`, que nunca se distribuye ni se incluye en las copias del código.
