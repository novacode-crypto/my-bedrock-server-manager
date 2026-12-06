# Copias de seguridad

Este documento explica cómo funciona el sistema de backups de Minecraft Bedrock Server Manager V2: dónde viven, qué etiquetas existen, cómo se verifican, cómo se restaura de forma segura y cómo opera la retención automática.

## Dónde viven y cómo se organizan

- Cada copia es un **zip comprimido (deflate)** guardado en la carpeta `backups/` de la raíz del proyecto.
- El catálogo es `backups/index.json`, que registra cada copia con su mundo, fecha y etiqueta, de modo que el panel puede listarlas y filtrarlas.

## Etiquetas

Toda copia lleva una etiqueta que indica su origen:

| Etiqueta | Origen | Retención |
| --- | --- | --- |
| Manual | La crea un usuario desde el panel o con `backup.bat`. | Sujeta a la retención habitual. |
| Automatic | La genera el panel de forma automática durante su funcionamiento. | Sujeta a la retención habitual. |
| Before Update | La crea el actualizador antes de actualizar el servidor. | **Protegida: no se autoborra nunca.** |
| Before Content Change | La crea el panel antes de cambios de contenido que afectan a un mundo. | Sujeta a la retención habitual. |
| Recovery | Copias de protección ante recuperaciones y restauraciones (por ejemplo, "Recovery Pre-Restore"). | **Protegida: no se autoborra nunca.** |

## En caliente o consistente

- **En caliente**: el servidor sigue encendido mientras se comprime el mundo. Es cómodo, pero conlleva un pequeño riesgo de inconsistencia, porque el mundo se está escribiendo durante la copia.
- **Consistente**: el panel hace una **parada breve**, copia con el mundo quieto y vuelve a arrancar. Es la opción recomendada para copias importantes.

## Verificación de integridad

Cada copia se verifica con **CRC32 de cada entrada del zip** y comprobando la **presencia de `level.dat`**. Una copia con CRC erróneo o sin `level.dat` no se considera válida para restaurar.

## Restaurar: procedimiento seguro completo

La restauración sigue siempre este orden, pensado para que un error nunca deje el mundo irrecuperable:

1. **Parada**: detiene el servidor si estaba encendido.
2. **Copia automática de protección**: crea una copia del estado actual con etiqueta **"Recovery Pre-Restore"**; si te equivocas, puedes volver a este punto.
3. **Extracción**: extrae la copia elegida sobre el mundo.
4. **Validación**: comprueba la integridad y la estructura del mundo restaurado.
5. **Arranque**: enciende el servidor y verifica la salud.

Toda restauración exige **confirmación explícita** y queda registrada en la auditoría. Los miniadmin no pueden restaurar copias (ver [USERS-AND-PERMISSIONS.md](USERS-AND-PERMISSIONS.md)).

## Exportar y eliminar

- **Exportar**: descarga el zip de una copia para guardarlo fuera del PC (disco externo, almacenamiento en la nube). Un backup que vive en el mismo disco que el servidor no protege contra un fallo de disco, así que exporta con regularidad las copias que de verdad importan.
- **Eliminar**: el borrado manual exige confirmación explícita y actualiza `backups/index.json`.

## Retención automática

- Por defecto se conservan **10 copias por mundo** (valor configurable en `config/panel.json`, ver [CONFIGURATION.md](CONFIGURATION.md)); al superarse, las más antiguas se eliminan automáticamente.
- Las etiquetas **Before Update** y **Recovery** **no se autoborran nunca** por retención: solo desaparecen si alguien las elimina a mano, con su confirmación.

## Scripts de línea de comandos

- `backup.bat`: crea una copia desde la consola de Windows, con la misma implementación que usa el panel.
- `restore.bat`: inicia el flujo de restauración con el mismo procedimiento seguro y sus confirmaciones; nunca borra datos sin preguntar.

Antes de actualizar el servidor, el panel crea por su cuenta la copia "Before Update": más detalles del flujo completo en [UPDATES.md](UPDATES.md).
