# Actualizaciones del servidor

Este documento explica cómo se actualiza el Bedrock Dedicated Server con Minecraft Bedrock Server Manager V2, tanto desde el panel como con `update-server.bat`, qué pasa si algo falla y cómo revertir a una versión anterior.

## Dos caminos, el mismo flujo

- **Panel**: sección Configuración → Actualizaciones, accesible **solo para el superadmin**.
- **Consola**: el script `update-server.bat`.

Ambos usan la misma implementación (los scripts .bat delegan en el backend) y siguen el mismo flujo seguro que se describe a continuación.

## Elegir e instalar una versión concreta (sección "Descargar servidor")

Además de la actualización a la última, el panel tiene una sección **Descargar servidor** (solo superadmin) para instalar cualquier versión oficial concreta, antigua o preview:

1. **Catálogo desde espejos verificados**: el panel consulta el índice público de versiones BDS (repositorio `EndstoneMC/bedrock-server-data`) en dos espejos verificados: GitHub raw y jsDelivr. El último catálogo queda en caché local, así que la lista también se muestra sin conexión (aviso "mostrando caché").
2. **Selector con búsqueda**: dropdown estilizado con todas las versiones estables y previews, filtrable por texto y con marcas de "más reciente" e "instalada".
3. **Verificación antes de instalar**: al elegir una versión, el panel comprueba en minecraft.net que el paquete existe y muestra su tamaño real, la URL oficial completa y la huella SHA-256 publicada por el índice.
4. **Descarga oficial + SHA-256**: la descarga SIEMPRE se hace desde el CDN oficial de minecraft.net (nunca desde terceros) y se verifica la huella SHA-256; si no coincide, el paquete se descarta y no se instala nada. Si el zip ya se había descargado antes y su SHA-256 coincide, se reutiliza sin volver a descargar.
5. **Instalación según el estado**:
   - Sin servidor instalado: **primera instalación** — descarga, verificación y extracción completa en `server/` (quedan `bedrock_server.exe`, packs y configuración por defecto; el servidor no arranca solo).
   - Con servidor instalado: **mismo flujo seguro** que la actualización (backup "Before Update" → parada limpia → conservar mundos y configuración → validar → reiniciar → health check).

El catálogo y la descarga requieren Internet solo en ese momento; el resto del panel sigue funcionando sin conexión.

## Flujo completo de actualización

1. **Consulta oficial**: el actualizador detecta la versión instalada y consulta la versión oficial vigente en minecraft.net (página https://www.minecraft.net/en-us/download/server/bedrock). Muestra **Actual → Nueva** para que decides con información clara.
2. **Comprobación de espacio**: verifica que hay espacio en disco suficiente para descargar y extraer el paquete.
3. **Backup "Before Update"**: crea automáticamente una copia del estado actual con esa etiqueta, que la retención nunca borra (ver [BACKUPS.md](BACKUPS.md)).
4. **Parada limpia**: detiene el servidor de forma ordenada antes de tocar archivos.
5. **Extracción protegida**: extrae el nuevo paquete **conservando los archivos protegidos**: `worlds/`, `server.properties`, `permissions.json` y `allowlist.json`. El actualizador **nunca borra mundos**.
6. **Validación**: comprueba que el paquete extraído es coherente (presencia de `bedrock_server.exe` y estructura esperada).
7. **Reinicio y health check**: arranca la nueva versión y ejecuta la verificación de salud. Si el resultado queda en verde, la actualización terminó correctamente.

## Si la actualización falla

- El backup "Before Update" **se conserva**, así que siempre puedes volver al estado anterior restaurándolo.
- Si el servidor no arranca tras actualizar, el sistema de **auto-recovery** intenta reinicios controlados con límite (por defecto 3 intentos con pausa de 30 segundos) y, si no se resuelve, deja el servidor detenido con diagnóstico y notificación; nunca entra en bucle infinito.
- Puedes usar el **modo seguro** manual para diagnosticar, desactivar contenido problemático y restaurar el último estado bueno, siempre con confirmación explícita (ver [TROUBLESHOOTING.md](TROUBLESHOOTING.md)).

## Revertir a una versión anterior

Si necesitas volver atrás, descarga el zip oficial de la versión anterior desde la URL oficial con su número de versión:

`https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-<VERSION>.zip`

Sustituye `<VERSION>` por la cifra exacta que el panel mostraba como versión "Actual" antes de actualizar, y aplica la actualización con la vía offline descrita a continuación. El resto del flujo (backup, parada, extracción protegida, validación y health check) es idéntico.

## Vía offline con zip manual

Si el PC no tiene Internet en ese momento, o prefieres controlar tú la descarga:

1. Descarga a mano el zip oficial de la versión deseada desde minecraft.net (puedes hacerlo en otro PC y pasarlo).
2. En Configuración → Actualizaciones, elige la opción de usar un zip manual y selecciona el archivo.
3. Desde ese punto el flujo es el mismo: backup "Before Update", parada limpia, extracción conservando los archivos protegidos, validación, reinicio y health check.

## Buenas prácticas

- Actualiza en una hora tranquila o con pocos jugadores conectados: la parada y el reinicio interrumpen la partida.
- No omitas el backup "Before Update": es la red de seguridad principal del proceso.
- Antes de actualizar, revisa las notas de la versión publicadas en minecraft.net: las actualizaciones de Minecraft pueden cambiar el formato de los mundos y la compatibilidad de los complementos.

## Servidores múltiples (instancias)

Además de actualizar el servidor de siempre, el panel puede **crear y conservar varios servidores completos** (instancias), cada uno con su propia versión, su mundo y sus puertos, y **activar uno a la vez**:

- La instancia **Principal** es la carpeta `server/` de siempre: no se mueve ni se migra nada. Las instancias adicionales viven en `servers/<nombre>/`.
- Se crean desde el Dashboard (**+ Nueva instancia**) o desde Descargar servidor (**Crear instancia nueva con esta versión**). La descarga usa el mismo flujo verificado (URL oficial de minecraft.net + SHA-256 del índice de espejos) y reutiliza un zip ya descargado si su huella coincide.
- Cada instancia recibe un **par de puertos UDP propio** (19134/19135, 19136/19137…; la Principal conserva 19132/19133). Para conectar un celular a una instancia que no es la Principal: Jugar → Servidores → Añadir servidor, con la IP del PC y el puerto de esa instancia.
- Cambiar de instancia exige el servidor detenido (Detener → Activar otra → Iniciar). La consola, los mundos, los backups y los jugadores del panel siempre corresponden a la instancia activa.
- **Regla de cliente**: cada versión de servidor exige en el celular la misma versión de juego (paquete `bedrock-server-1.26.66.1` → cliente `1.26.66`). El panel muestra ese dato en el selector de versiones y en cada instancia; para versiones antiguas avisa de que las tiendas ya no las ofrecen, y para previews de que solo admiten clientes Preview. No existe un archivo oficial de Mojang con esta equivalencia: el número del paquete del servidor es la referencia.
- Un mundo **no puede bajar de versión**: por eso cada instancia tiene su mundo propio y no se recomienda copiar el mundo principal hacia una instancia con versión antigua.
