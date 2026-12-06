# Usuarios y permisos

Este documento explica los roles de Minecraft Bedrock Server Manager V2, qué puede hacer cada uno, cómo se crean y administran los usuarios y cómo se aprueban comandos y contenido para los administradores secundarios.

## Roles disponibles

| Rol | Alcance |
| --- | --- |
| superadmin | Control total del panel y del servidor: mundos, backups, contenido, usuarios, configuración, actualizaciones y firewall. |
| miniadmin | Ayudante de confianza con permisos granulares activados por casilla; sin acceso a las funciones críticas. |

El primer usuario se crea en la pantalla "Crear SuperAdmin" del primer arranque del panel, que **solo acepta la creación desde localhost del PC servidor** (los motivos técnicos están en [SECURITY.md](SECURITY.md)). Ese primer usuario es superadmin, y desde su cuenta se crean los demás.

## Matriz de permisos del miniadmin

El superadmin activa permisos por casilla para cada miniadmin. Lo que no está activado no se muestra en la interfaz y, además, el backend lo deniega en la API.

| Área | Puede habilitarse a criterio del superadmin | Nunca disponible para miniadmin |
| --- | --- | --- |
| Consola | Ver la consola y ejecutar **solo los comandos Bedrock aprobados explícitamente**. | Ejecutar comandos del sistema operativo: jamás existe esa vía, con ningún rol. |
| Estado y métricas | Consultar el estado del servidor y sus métricas. | Detener o deshabilitar la supervisión de salud. |
| Contenido | Importar e instalar .mcaddon/.mcpack, según el permiso otorgado. | Borrar mundos o alterar la configuración global del servidor. |
| Jugadores | Gestionar entradas (por ejemplo, allowlist o expulsiones), según el permiso otorgado. | Restaurar copias de seguridad (toda restauración queda para el superadmin). |
| Administración | — | Crear, editar o deshabilitar usuarios; tocar el firewall; ejecutar scripts del sistema; actualizar el servidor. |

En resumen, un miniadmin **nunca** puede: borrar mundos, restaurar backups, gestionar usuarios, modificar el firewall, ejecutar comandos del sistema operativo, usar los scripts .bat ni actualizar el servidor.

## Crear, editar y deshabilitar usuarios

1. Entra al panel como superadmin y abre la sección de usuarios.
2. Para crear: define nombre, contraseña y rol; si el rol es miniadmin, marca sus permisos casilla por casilla.
3. Para editar: cambia permisos o contraseña en cualquier momento; el cambio aplica a partir de la siguiente acción del usuario.
4. Para deshabilitar: desactiva la cuenta sin borrarla. El acceso queda revocado de inmediato y el historial de auditoría se conserva.

## Aprobar comandos Bedrock para miniadmin

- La lista de comandos Bedrock aprobados la mantiene el superadmin y se guarda en `config/panel.json` (ver [CONFIGURATION.md](CONFIGURATION.md)).
- Añade cada comando de forma explícita (por ejemplo, `/say`, `/list` o `/kick`); un miniadmin que intenta un comando no aprobado recibe una denegación y el intento queda registrado.
- Recuerda que los comandos llegan al stdin del proceso BDS, no al sistema operativo: aprobar un comando solo otorga poder dentro de Minecraft.

## Aprobar contenido para miniadmin

Si el superadmin habilita la gestión de contenido, el miniadmin puede importar complementos .mcaddon/.mcpack. El panel marca la compatibilidad de cada pack con colores: verde compatible, amarillo con dependencia faltante, naranja desconocida y rojo incompatible, lo que ayuda a decidir antes de asociar un pack a un mundo.

## Auditoría de acciones

Todas las acciones sensibles de usuarios (creaciones, cambios de permisos, deshabilitaciones, comandos ejecutados o denegados) quedan en el audit log diario de `data/audit/`, descrito en [SECURITY.md](SECURITY.md). Revisarlo periódicamente es la forma más sencilla de supervisar a los miniadmin.

## Cambiar contraseñas

Cada usuario puede cambiar su propia contraseña desde el panel, y el superadmin puede cambiar la de cualquier cuenta. Las contraseñas se almacenan con scrypt y sal, así que nunca se pueden leer: solo se sustituyen por una nueva.
