# Farmacia La Grita: control operativo de FarmaWorld y Farmacia Jauregui

Sistema web de contingencia para registrar ventas, cobros, clientes y cierres de caja, incluso durante apagones o sin internet. La facturación fiscal se sigue haciendo en el sistema fiscal de cada farmacia: los comprobantes que emite esta app son documentos internos de control.

La app se instala como **Farmacia La Grita** y atiende a dos farmacias de la misma propietaria:

| Farmacia | Esquema en Supabase | Usuarios de acceso | Colores |
| --- | --- | --- | --- |
| **FarmaWorld San Gerardo C.A.** | `public` | `usuario@SUPABASE_LOGIN_DOMAIN` | Azul `#0b2a8a` y cian `#00a8d8` |
| **Farmacia Jauregui** (La Grita) | `lagrita` | `usuario@SUPABASE_LOGIN_DOMAIN_LAGRITA` (por defecto `usuario@lagrita.<SUPABASE_LOGIN_DOMAIN>`) | Verde `#206733` y naranja `#f15722` |

En la pantalla de acceso, un selector elige la farmacia antes de ingresar. Las dos comparten el enlace, la app y el proyecto de Supabase, pero cada una tiene sus propios productos, precios, tasas, clientes, ventas, turnos, cierres, configuración y cuentas de caja y de administración. Una cuenta de una farmacia no puede ingresar ni consultar datos de la otra. En cada dispositivo, la sesión y los datos sin conexión de cada farmacia se guardan por separado.

Cada farmacia se muestra con su logo y su paleta en toda la app (acceso, menú, barra superior, punto de venta, comprobantes y PDF), así se distingue a simple vista en cuál se está vendiendo. Los colores están definidos como variables en `src/app/styles.css` (`:root` para FarmaWorld y `:root[data-branch="lagrita"]` para Jauregui); los colores de estado (en línea, éxito, avisos) son comunes a las dos.

## SQL pendiente por aplicar en Supabase

Ninguna de estas migraciones se ha ejecutado todavía. Aplícalas en **SQL Editor**, en este orden, cuando se publique esta versión:

| Paso | Archivo | Farmacia | Qué hace |
| --- | --- | --- | --- |
| 1 | [supabase/migrations/202612140015_cajeras_sin_montos.sql](supabase/migrations/202612140015_cajeras_sin_montos.sql) | FarmaWorld | Las cajeras dejan de recibir importes en turnos, cierres y panel. Solo ejecuta esta: las 001–014 ya están en producción. |
| 2 | [supabase/sucursales/lagrita.sql](supabase/sucursales/lagrita.sql) | Jauregui | Crea todo el esquema `lagrita` (equivale a 001–015, ya incluye la 015). Una sola vez. |
| 3 | **Project Settings → Data API → Exposed schemas**: agrega `lagrita` | Jauregui | Publica el esquema para la app. |
| 4 | Usuarios en Auth + perfil del administrador (ver [Habilitar Farmacia Jauregui](#habilitar-farmacia-jauregui-esquema-lagrita), pasos 4 a 6) | Jauregui | Cuentas propias de Jauregui. |
| 5 | [supabase/sucursales/lagrita_configurar_cajas.sql](supabase/sucursales/lagrita_configurar_cajas.sql) | Jauregui | Vincula `cajera1` a `cajera3` con las cajas 1 a 3. |
| 6 | SQL del inventario de Jauregui (se preparará con el archivo de productos) | Jauregui | Carga su catálogo. No uses el de FarmaWorld. |

Cada archivo corre en una sola transacción: si algo falla, no deja cambios a medias. La app funciona antes de aplicar la 015 (la pantalla ya oculta los montos a las cajeras), pero hasta aplicarla el servidor todavía los envía.

## Funciones

- **Punto de venta** con cobros en USD, Bs. (VES) y pesos (COP), pagos mixtos y cálculo del cambio en la moneda de cada pago.
- **Facturas en espera**: permite pausar una factura sin cobrarla (por ejemplo, si el cliente quiere agregar algo o el punto de venta no responde), atender a otro cliente y retomarla después.
- **Funcionamiento sin conexión**: la app se instala en el dispositivo. El catálogo, la tasa, las ventas pendientes y las facturas en espera quedan cifrados en el navegador y se sincronizan al volver la red.
- **Catálogo con precio por costo**: el precio de venta se calcula desde el costo y un porcentaje de ganancia general. Las existencias no se controlan.
- **Turnos y cierres diarios** de las cajas 1, 2 y 3 y de Administración, con PDF por turno y consolidado.
- **Historial de ventas** con anulaciones autorizadas por administración, **pendientes fiscales**, **reportes** y **clientes**.
- **Montos solo para administración**: las cajeras ven cuántas ventas hicieron y qué productos y unidades vendieron, pero no totales, cobros por moneda, descuentos, reportes ni PDF de cierre. Sí ven los precios en el punto de venta y el comprobante de cada venta para atender al cliente.
- **Recordar este equipo**: en la caja de la farmacia, la app abre con un toque sin volver a pedir la clave local ni la contraseña, aunque se cierre o se vaya la luz.

Tecnología: Next.js 16 y React 19 con TypeScript; Supabase (PostgreSQL, Auth y RLS) con la lógica de negocio en funciones SQL; IndexedDB cifrado con AES-GCM; despliegue en Netlify.

## Facturas en espera

1. Con productos en la venta actual, pulsa **Pausar factura**. La venta queda en **Facturas en espera** con su cliente, productos, descuento y pagos anotados, y el carrito se vacía para atender a otro cliente.
2. Pulsa **Retomar** para continuar una factura. Si en ese momento hay otra venta en curso, esta pasa a espera automáticamente, así que no se pierde ninguna.
3. **Descartar** elimina la factura en espera sin registrar ninguna venta.

Una factura en espera no es una venta: no se envía al servidor, no aparece en el historial ni en los cierres y no reserva productos. Al retomarla se aplican los precios vigentes del catálogo. Si sales del punto de venta con productos en el carrito, la venta pasa a espera. Se guardan hasta 20 por usuario, cifradas en el dispositivo preparado, y siguen disponibles si se cierra la app. En un dispositivo sin preparar solo duran mientras la app esté abierta. Son de cada cajera y de cada equipo: no se comparten entre dispositivos.

## Instalación de FarmaWorld (esquema `public`)

1. En **SQL Editor** de Supabase, ejecuta por orden los archivos de [supabase/migrations](supabase/migrations), una sola vez cada uno.
2. En **Authentication**, deshabilita el registro público y el acceso anónimo. Crea los usuarios desde **Users** con el correo confirmado, usando alias del tipo `administrador@tu-dominio-de-acceso`. En la app se escribe solo `administrador`.
3. Crea el perfil de cada cuenta en **SQL Editor** (rol `admin` o `cashier`):

   ```sql
   insert into public.profiles (id, username, role)
   values ('UUID_COPIADO_DE_AUTH', 'administrador', 'admin');
   ```

4. Para las cajas, crea `cajera1`, `cajera2` y `cajera3` en Auth, escribe el dominio en [supabase/configurar_cajas.sql](supabase/configurar_cajas.sql) y ejecútalo.

## Habilitar Farmacia Jauregui (esquema `lagrita`)

FarmaWorld no se modifica ni se interrumpe: el script solo crea objetos nuevos en los esquemas `lagrita` y `lagrita_private`.

1. Publica primero esta versión de la app. Mientras Jauregui no esté habilitada, la app muestra «Farmacia Jauregui aún no está habilitada en el servidor» al intentar ingresar.
2. En **SQL Editor**, ejecuta **una sola vez** [supabase/sucursales/lagrita.sql](supabase/sucursales/lagrita.sql). Crea las tablas, funciones y permisos de Jauregui, equivalentes a las migraciones 001 a 015, con catálogo, ventas y clientes vacíos. Si el esquema ya existe, el script se detiene sin cambiar nada.
3. En **Project Settings → Data API → Exposed schemas**, agrega `lagrita` y guarda.
4. Elige el dominio de acceso de Jauregui. Por defecto es `lagrita.` seguido de `SUPABASE_LOGIN_DOMAIN` (por ejemplo, `lagrita.tu-dominio-de-acceso`). Para usar otro, define `SUPABASE_LOGIN_DOMAIN_LAGRITA` en Netlify (Builds y Functions) y vuelve a desplegar.
5. En **Authentication → Users**, crea las cuentas de Jauregui con ese dominio, el correo confirmado y contraseñas distintas de las de FarmaWorld. Por ejemplo, `administrador@lagrita.tu-dominio-de-acceso` y `cajera1@…` a `cajera3@…`.
6. Crea el perfil del administrador en el esquema de Jauregui:

   ```sql
   insert into lagrita.profiles (id, username, role)
   values ('UUID_COPIADO_DE_AUTH', 'administrador', 'admin');
   ```

7. Escribe el dominio en [supabase/sucursales/lagrita_configurar_cajas.sql](supabase/sucursales/lagrita_configurar_cajas.sql) y ejecútalo para vincular las cajas 1, 2 y 3.
8. Ingresa como administrador de Jauregui y revisa **Configuración**: nombre, dirección, teléfono, porcentaje de ganancia y tasas. Luego carga el inventario de Jauregui (ver [Importación de inventario](#importación-de-inventario)). No uses el inventario de FarmaWorld.
9. Cada cajera elige **Farmacia Jauregui** en el acceso, inicia su turno y prepara su dispositivo, igual que en FarmaWorld.

El logo (`public/jauregui-logo.jpeg`, 1280 × 539) es la versión horizontal del manual de marca, redibujada en vector con la tipografía libre Outfit en lugar de Sofia Pro. Si tienes el archivo original, reemplázalo con la misma proporción. Escribe el RIF en `src/lib/branches.ts`; mientras esté vacío, los comprobantes y PDF no lo muestran. El nombre «Farmacia La Grita» que la base trae por defecto se muestra como «Farmacia Jauregui»; en **Configuración** se puede escribir otro nombre.

### Migraciones nuevas

Toda migración futura debe aplicarse a las dos farmacias. Después de agregar un archivo en `supabase/migrations`:

```bash
node scripts/sucursal-sql.mjs                                          # regenera supabase/sucursales/*.sql para instalaciones nuevas
node scripts/sucursal-sql.mjs lagrita supabase/migrations/ARCHIVO.sql  # imprime la versión de esa migración para Jauregui
```

Ejecuta en Supabase la migración original (FarmaWorld) y su versión traducida (Jauregui). `npm test` falla si los archivos de `supabase/sucursales` no están al día.

## Despliegue en Netlify

El repositorio incluye `netlify.toml` y `.nvmrc` (Node 24, adaptador de Next.js). Rama `main`, comando `npm run build`, directorio de publicación `.next`. No uses un despliegue estático: el acceso usa la función `/api/login`.

| Variable | Valor |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | URL del proyecto de Supabase |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Clave publicable del proyecto |
| `SUPABASE_LOGIN_DOMAIN` | Dominio de acceso de FarmaWorld, sin @ |
| `SUPABASE_LOGIN_DOMAIN_LAGRITA` | Opcional. Dominio de acceso de Jauregui, sin @ |

Habilita las variables para Builds y Functions y vuelve a desplegar después de cambiarlas. La app necesita solo la clave publicable: no publiques contraseñas ni la clave `service_role`. La insignia «Powered by Netlify» se desactivó desde **Project configuration → General**.

### Cambiar el enlace a Farmacia La Grita

El nombre del enlace `*.netlify.app` se cambia en Netlify, no en el código: **Project configuration → General → Project details → Change project name** (por ejemplo, `farmacia-la-grita`, que da `https://farmacia-la-grita.netlify.app`). El enlace anterior deja de funcionar.

Un dominio nuevo es, para el navegador, otra app con su propio almacenamiento. Antes de cambiarlo:

1. En cada equipo, abre la app con internet y espera a que no queden ventas por sincronizar (ni facturas en espera que se quieran conservar).
2. Cambia el nombre en Netlify.
3. En cada equipo, abre el enlace nuevo, instala la app otra vez y vuelve a preparar el dispositivo (y marca **Recordar este equipo** en las cajas).

No cambies `SUPABASE_LOGIN_DOMAIN`: es el dominio de los usuarios de Supabase, no el del enlace.

## Operación durante un apagón

- Con internet, inicia sesión en el teléfono, tableta o computadora y pulsa **Preparar dispositivo**. Registra una clave local de al menos 12 caracteres. Comprueba que el menú muestre **Dispositivo preparado** antes de cortar la red.
- **Recordar este equipo** (marcado por defecto para cajeras, desmarcado para administración): la próxima vez, la pantalla de acceso muestra **Entrar como cajera1** y abre sin pedir la contraseña ni la clave local, con o sin internet. La sesión queda guardada en el equipo y, al volver la red, sincroniza sola, sin **Reconectar**. Úsalo solo en los equipos de la farmacia: quien tenga el equipo en la mano puede abrir ese usuario.
- En un equipo compartido, cada usuario recordado aparece en la lista. **Cambiar de usuario** (en el menú) vuelve a la pantalla de acceso sin olvidar a nadie. **Olvidar este equipo** (en el Resumen) borra la llave guardada: la próxima vez se piden la contraseña y la clave. Las ventas guardadas no se borran.
- La llave que recuerda el equipo es una llave del navegador que no se puede copiar ni exportar. Otro navegador, otro equipo, una ventana privada o borrar los datos del sitio obligan a preparar el dispositivo otra vez. La autorización sin conexión sigue venciendo según la configuración (de 1 a 72 horas); con internet se renueva sola.
- Sin **Recordar este equipo**, sin red se pulsa **Acceder sin conexión** con el usuario y la clave local, y al volver la red hay que pulsar **Reconectar** con la contraseña.
- Si en un mismo equipo entra otro usuario con su contraseña, el usuario recordado puede tener que pulsar **Reconectar** una vez para volver a sincronizar; puede seguir vendiendo mientras tanto.
- Instala la app cuando el navegador lo ofrezca. En iPhone o iPad, usa Safari y **Compartir → Añadir a pantalla de inicio**. Si el acceso instalado usa otro almacenamiento, prepáralo también con internet.
- Conserva la app y los datos del navegador mientras haya ventas pendientes. Borrar los datos, perder el dispositivo o usar una ventana privada puede impedir recuperar las ventas locales. Administración debe conciliar las operaciones pendientes de una cuenta antes de desactivarla.
- Una venta hecha en un equipo sin conexión no es visible para los demás hasta que ese equipo sincroniza. Sincroniza todos los equipos de la caja antes de cerrar un turno.
- En **Pendientes fiscales** (administración), registra la fecha y la referencia del documento fiscal una vez emitido. En **Reportes** (administración), elige el período y descarga el resumen. Los cobros se muestran netos por moneda, con el total de referencia en USD.
- Para impresión térmica, elige 58 mm u 80 mm en el comprobante y ajusta el ancho de papel en la impresora.

## Turnos y cierres diarios

- Las cuentas `cajera1`, `cajera2` y `cajera3` están vinculadas a las cajas 1, 2 y 3. La caja lógica 4 es **Administración**.
- En **Cierres diarios**, cada usuario pulsa **Iniciar turno** con conexión y prepara o actualiza su dispositivo. Al terminar, sincroniza las ventas y pulsa **Cerrar turno**. Se pueden abrir varios turnos al día. Un turno nocturno continúa hasta cerrarlo y su fecha de reporte es la de apertura (hora de Venezuela).
- Solo administración ve importes y descarga PDF: el de cada turno y el consolidado de los turnos cerrados de las tres cajas y de Administración, sin repetir ventas. Cada cajera ve solo sus turnos, con la cantidad de ventas, las unidades y los productos vendidos, sin montos. Desde la migración 015 el servidor ya no le envía importes.
- Los cobros se suman netos (recibido menos cambio) por moneda y método. Los equivalentes usan la tasa registrada en cada venta.
- Si una venta se sincroniza o se anula después del cierre, el cierre avisa que hay cambios. Su responsable emite una nueva versión del PDF sin perder la anterior.
- El servidor impide cerrar un turno o abrir uno nuevo mientras haya pendientes conocidos sin resolver, e identifica los equipos que los comunicaron.
- Los cierres anteriores a los turnos siguen en **Consultar cierres diarios anteriores al cambio**.

## Anulaciones

En **Historial de ventas → Anular factura**, la app verifica primero el estado en el servidor y pide un motivo. Si la sesión es de una cajera, pide la autorización puntual de administración sin cerrar la sesión de la cajera. Hace falta conexión. La venta anulada queda en el historial con su motivo, no se cuenta como venta y el PDF la identifica. No existe borrado físico de comprobantes. Las operaciones ya trasladadas al sistema fiscal siguen el procedimiento fiscal.

## Catálogo y precios

- El sistema **no controla existencias** (migración 008): las ventas no descuentan stock ni crean movimientos, y el catálogo no muestra cantidades. Las cantidades vendidas sí figuran en comprobantes y reportes.
- En **Configuración**, el **Porcentaje de ganancia (%)** (25 por defecto) define el precio: `precio = redondear(costo × (1 + porcentaje / 100), 2)`. Por ejemplo, un costo de USD 10 al 25 % da USD 12,50, que equivale a un margen del 20 % sobre la venta.
- Administración edita el **Nombre** y el **Precio de costo USD** de cada producto. Los códigos nuevos se generan automáticamente. Al cambiar el porcentaje se recalculan los productos con costo registrado; los que no tienen costo conservan su precio.
- Los costos son privados: solo los ve administración. Las cajeras reciben el precio de venta.
- Los productos activos sin precio aparecen como **Pendiente de precio** y no se pueden cobrar. El punto de venta muestra 50 resultados a la vez, con búsqueda por nombre o código.
- Los dispositivos sin conexión conservan los precios autorizados hasta sincronizar. La sincronización renueva el catálogo cuando cambian los precios.

## Importación de inventario

Desde **Inventario**, administración puede importar archivos CSV, XLS o XLSX de hasta 1.000 filas y 3 MB. La primera fila son los encabezados y en Excel se lee la primera hoja. Asigna las columnas de código interno, nombre y precio en USD. Usa punto o coma decimal sin separador de miles y fechas AAAA-MM-DD. En Excel, guarda los códigos con ceros iniciales como texto. El asistente identifica cada producto por su código, señala conflictos de código o de código de barras y muestra las diferencias antes de aplicar cambios. Las cantidades de los archivos se ignoran.

Cada farmacia importa su propio catálogo, ingresando con su cuenta de administración. Para cargas grandes también se puede preparar un script SQL contra el esquema de la farmacia (`lagrita.products` para Jauregui).

## Validación

- `npm ci` instala las versiones del archivo de bloqueo.
- `npm run typecheck` valida TypeScript; `npm run build` genera la versión de producción y la precaché sin conexión.
- `npm test` comprueba en PostgreSQL (PGlite) los cálculos decimales, migraciones, permisos, importación, ventas, turnos, anulaciones y el aislamiento entre FarmaWorld y Jauregui.
- `npx playwright install chromium` y `npm run test:e2e` (o `CHROMIUM_PATH=/ruta/chromium npm run test:e2e`) ejecutan en Chromium, con un backend simulado y credenciales ficticias, el flujo sin conexión, el selector de farmacia y las facturas en espera.
- Antes de usar Jauregui en producción, recorre el flujo en la dirección de Netlify con dos cuentas, dos dispositivos y datos de prueba: acceso por farmacia, preparación sin conexión, ventas, facturas en espera, cierres e impresión.

### Limpieza después de pruebas

[supabase/limpieza_preentrega.sql](supabase/limpieza_preentrega.sql) se ejecuta a mano en SQL Editor y actúa sobre FarmaWorld (`public`). En modo `SIMULAR` solo muestra los conteos. El modo de borrado vacía todo el historial operativo, así que úsalo solo si todos esos registros son ficticios. Conserva cuentas, perfiles, configuración y métodos de pago. Después, borra los datos locales del sitio en los dispositivos de prueba y vuelve a prepararlos.

## Historial de migraciones

| Migración | Cambio |
| --- | --- |
| 001–004 | Base: productos, ventas, administración, estados fiscales y orden de bloqueos al anular |
| 005 | Productos pendientes de precio |
| 006 | Cajas 1, 2 y 3 y cierres diarios |
| 007 | Turnos por caja, con PDF por turno y consolidado |
| 008 | Catálogo sin control de existencias (las cantidades anteriores se guardan en `private.stock_before_catalog_mode`) |
| 009 | Precio desde costo neto y ganancia sobre costo |
| 010 | Inventario simple y porcentaje de ganancia general |
| 011 | Catálogo completo y turnos de Administración (caja 4) |
| 012 | Cobros, cambio y cierres por moneda y método |
| 013 | Panel por turno completo |
| 014 | Pendientes compartidos entre equipos, anulaciones autorizadas y sesión local sin bloqueo por inactividad. Aplicada en producción el 19 de noviembre de 2026 |
| 015 | Cajeras sin montos: turnos, cierres y panel devuelven a las cajeras solo ventas, unidades y productos. **Pendiente de aplicar** |

Para Jauregui, todas se aplican juntas con `supabase/sucursales/lagrita.sql`. Las facturas en espera y **Recordar este equipo** no requieren migración: se guardan solo en el dispositivo.
