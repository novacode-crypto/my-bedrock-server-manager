# Seguridad

Este documento describe el modelo de seguridad real de Minecraft Bedrock Server Manager V2: qué protege, cómo lo hace y qué límites tiene. Está pensado para un entorno doméstico de red local y se apoya en varias capas independientes entre sí.

## Cuentas y contraseñas

- Las contraseñas nunca se guardan en claro: se almacenan como hash **scrypt con sal** individual, por lo que ni los administradores ni el panel pueden leerlas.
- Si alguien pierde su contraseña, no hay forma de recuperarla; lo único posible es definir una nueva.

## Sesiones web

- Las cookies de sesión son **HttpOnly** (inaccesibles para el JavaScript del navegador) y **SameSite=Strict** (no se envían desde otros sitios web).
- Las sesiones **caducan**: al vencer, hay que iniciar sesión de nuevo.
- Cada sesión lleva un **token CSRF** exigido en las acciones de modificación, lo que bloquea peticiones forjadas desde páginas externas.
- Hay **rate limiting** en los intentos repetidos de inicio de sesión y en las peticiones sensibles, para frenar ataques de fuerza bruta.

## Control de acceso por roles (RBAC)

Existen dos roles: **superadmin** (control total) y **miniadmin** (permisos granulares elegidos por el superadmin; los detalles están en [USERS-AND-PERMISSIONS.md](USERS-AND-PERMISSIONS.md)). El backend valida el rol y el permiso concreto en cada llamada a la API: ocultar un botón en la interfaz no es la única barrera, la denegación también ocurre en el servidor.

## Consola: comandos Bedrock, nunca del sistema operativo

- El navegador **jamás ejecuta comandos del sistema operativo**. Lo que se escribe en la consola web se entrega al **stdin del proceso BDS**: llega a Minecraft, no a Windows.
- Un miniadmin solo puede enviar comandos incluidos en la **lista blanca (allowlist) de comandos Bedrock** aprobados explícitamente por el superadmin; con ningún rol existe una vía para ejecutar comandos del sistema desde la consola.

## Auditoría

- Las acciones de administración se registran en un **audit log en formato JSONL diario** dentro de `data/audit/`: cada línea es un evento JSON con fecha, usuario, acción y detalle.
- Ese registro permite reconstruir quién hizo qué y cuándo, incluidos los intentos denegados por permisos o por comandos no aprobados.

## Validación de entradas y confirmaciones destructivas

- Todas las rutas de la API validan sus entradas y aplican **protección anti path-traversal**: no es posible salir de las carpetas previstas (`worlds/`, `backups/`, `content/`, etc.) manipulando nombres de archivo con rutas relativas o absolutas.
- Las operaciones destructivas (borrar mundos, restaurar copias, desactivar contenido) exigen **confirmación explícita** en la interfaz, y los scripts .bat nunca borran datos sin confirmación.

## El panel vive en la LAN

- El panel está diseñado para red local: escucha en la interfaz de la LAN y no incluye mecanismos de exposición a Internet ni port forwarding.
- La **primera cuenta SuperAdmin solo puede crearse desde localhost (127.0.0.1) del PC servidor**: desde otro dispositivo de la red, la pantalla "Crear SuperAdmin" del primer arranque no acepta la cuenta. Así se garantiza que quien instala el producto es quien define el primer administrador.

## Protección de secretos

- `data/secret.key` se genera localmente en el PC durante la instalación y protege las sesiones del panel.
- Esa clave **nunca se incluye en las copias del código ni en `.env.example`**, y no debe compartirse ni subirse a ningún repositorio: pertenece únicamente al PC donde se generó.
- Si el archivo se pierde, las sesiones activas dejan de validar y habrá que iniciar sesión de nuevo; los mundos y las copias de seguridad no se ven afectados.

## Límites honestos

- Mojang no publica un hash oficial del zip de BDS, por lo que el instalador valida la integridad del paquete mediante CRC y la presencia de `bedrock_server.exe`, y lo documenta así.
- Este modelo de seguridad está pensado para una red local doméstica: no sustituye las medidas de un entorno público expuesto a Internet, escenario para el que el producto no está diseñado.
