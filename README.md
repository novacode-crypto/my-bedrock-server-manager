# Minecraft Bedrock Server Manager V2

**Minecraft Bedrock Server Manager V2** es un panel de administración web, en español, que convierte un PC con Windows en un servidor de Minecraft Bedrock completo: instala y gestiona el **Bedrock Dedicated Server (BDS) oficial de Mojang** y añade sobre él herramientas profesionales para administrar mundos, contenido, jugadores, copias de seguridad, actualizaciones y seguridad. Está pensado para hogares y grupos pequeños que juegan en red local (LAN/Wi-Fi), sin exponer nada a Internet.

Versión del panel: **2.0.0**. El producto es *offline-first*: tras la instalación todo funciona en local, y Internet solo se usa para consultar la versión oficial y actualizar.

## Características principales

- **Panel web en español** accesible desde el navegador de cualquier equipo de la red local (puerto TCP 8788), sin instalar nada en los clientes.
- **Gestión de mundos**: crear mundos al momento o guardarlos como borrador, activarlos con un procedimiento seguro y consultar sus miniaturas.
- **Copias de seguridad** con etiquetas, verificación de integridad, restauración protegida y retención automática.
- **Biblioteca de contenido**: importación de complementos .mcaddon y .mcpack con estados de compatibilidad visuales.
- **Consola web en tiempo real** con historial, filtros por nivel, búsqueda y autoscroll; los comandos llegan solo al proceso del servidor de Minecraft, nunca al sistema operativo.
- **Roles de usuario**: superadmin con control total y miniadmin con permisos granulares y comandos aprobados uno a uno.
- **Registro de auditoría** de las acciones de administración.
- **Actualizador del servidor** que conserva mundos y configuración y crea una copia previa automática.
- **Descargar servidor**: sección para elegir e instalar cualquier versión oficial concreta (estable o preview) desde espejos verificados, con verificación SHA-256 y extracción automática en `server/`.
- **Servidores múltiples (instancias)**: crea y conserva varios servidores completos con versiones distintas (cada uno con su mundo y sus puertos) y activa una a la vez desde el Dashboard; el panel indica en todo momento qué versión de cliente oficial necesita cada celular.
- **Auto-recuperación** ante fallos con límite de reintentos, y modo seguro manual para diagnóstico.
- **Health Score y métricas reales** de CPU y RAM del proceso del servidor (nunca valores inventados).

## Requisitos

| Requisito | Detalle |
| --- | --- |
| Sistema operativo | Windows 10 (build 10.0.15063) o superior, 64 bits, o Windows Server 2016 o posterior |
| Node.js | 18 LTS o superior (el instalador descarga el MSI oficial desde nodejs.org si falta) |
| Memoria | 4 GB de RAM como mínimo recomendado (requisito de Mojang para BDS) |
| CPU | Equiparable a Intel i3-3210 o AMD A8-7600 (recomendación oficial de Mojang) |
| Internet | Solo para la instalación inicial, las actualizaciones y la consulta de versión |
| Dependencias | Ninguna: el backend no usa paquetes npm externos (no existe node_modules) |

## Estructura de carpetas

```text
Minecraft-Bedrock-Server Manager-V2/
├── install.bat, setup.bat, start-server.bat, stop-server.bat, restart-server.bat,
│   start-panel.bat, start-all.bat, stop-all.bat, backup.bat, restore.bat,
│   update-server.bat, status.bat, open-panel.bat
├── README.md
├── .env.example
├── server/                  <- Bedrock Dedicated Server real (lo llena el instalador; NO se toca a mano)
├── backend/src/             <- API y servicios (Node.js sin dependencias)
├── frontend/                <- SPA estática servida por el backend (sin CDN, todo local)
├── data/                    <- Datos del panel: usuarios, sesiones, auditoría, thumbnails, registros
├── config/                  <- panel.json y plantillas
├── content/                 <- Biblioteca de contenido: addons/, behavior-packs/, resource-packs/, skins/, shaders/, manifests/, metadata/
├── worlds/                  <- Mundos (almacén canónico del panel)
├── backups/                 <- Backups .zip + index.json
├── logs/                    <- panel/, bds/, crashes/
├── tutorial/chapters/       <- Contenido JSON del tutorial web
├── assets/                  <- Logo del producto
├── scripts/                 <- PowerShell auxiliares (instalación node, firewall, autostart)
├── docs/                    <- Documentación completa
└── downloads/               <- Zips oficiales descargados por el actualizador
```

## Inicio rápido en 5 pasos

1. **Instala**: ejecuta `install.bat`. Descarga el servidor oficial desde minecraft.net, instala Node.js si falta, prepara las carpetas y crea las reglas de firewall. Guía completa en [docs/INSTALL.md](docs/INSTALL.md).
2. **Crea la cuenta SuperAdmin**: abre `http://localhost:8788` en el PC servidor y define el usuario administrador principal. Por seguridad, la creación solo se acepta desde el propio equipo.
3. **Prepara tu primer mundo**: créalo desde el panel (al momento o como borrador) y actívalo; el panel hace copia previa, aplica el cambio y verifica el estado.
4. **Inicia el servidor**: con `start-all.bat` (panel + servidor de una vez) o `start-server.bat`, o con el botón de encendido del panel. Los procesos quedan en segundo plano: puedes cerrar la ventana y siguen en marcha (`stop-all.bat` los detiene). Comprueba que el Health Score está en verde.
5. **Invita a los jugadores**: desde la misma red Wi-Fi, añaden el servidor con la IP del PC y el puerto 19132. Detalles en [docs/NETWORKING.md](docs/NETWORKING.md).

## Documentación completa

| Documento | Contenido |
| --- | --- |
| [INSTALL.md](docs/INSTALL.md) | Instalación paso a paso con install.bat |
| [CONFIGURATION.md](docs/CONFIGURATION.md) | config/panel.json, server.properties y variables de entorno |
| [NETWORKING.md](docs/NETWORKING.md) | Red LAN, firewall y conexión desde PC, Android e iPhone |
| [SECURITY.md](docs/SECURITY.md) | Modelo de seguridad: sesiones, contraseñas, auditoría y consola |
| [USERS-AND-PERMISSIONS.md](docs/USERS-AND-PERMISSIONS.md) | Roles, permisos granulares y gestión de usuarios |
| [BACKUPS.md](docs/BACKUPS.md) | Copias de seguridad, restauración y retención |
| [UPDATES.md](docs/UPDATES.md) | Actualización del servidor, incluida la vía offline |
| [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Problemas frecuentes, logs y Health Score |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Arquitectura técnica del producto |

## Avisos importantes

- **EULA de Mojang**: el software del servidor pertenece a Mojang y su uso está sujeto al Acuerdo de Licencia de Usuario Final de Minecraft y a las normas de uso para servidores publicadas en minecraft.net. Al instalar, aceptas dichos términos.
- **El zip no incluye el servidor de Minecraft**: este producto no redistribuye software de Mojang. El instalador y el actualizador descargan siempre el paquete oficial desde minecraft.net durante la instalación o la actualización; la distribución no lo lleva incluido.
