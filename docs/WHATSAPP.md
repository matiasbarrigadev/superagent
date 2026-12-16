# WhatsApp a fondo

Superagent habla por WhatsApp a través de [WAHA](https://waha.devlike.pro) con el motor **GOWS**: sin navegador, por
WebSocket, versión `gows-2026.10.1`. El agente usa WhatsApp como una persona que lo conoce bien, siempre dentro de
lo que permite su rol y la política de cada número.

## Lo que hace el agente en una conversación

| Qué | Herramienta | Quién la tiene |
|---|---|---|
| Responder, citando un mensaje (`citar: M-n`) | `responder` | Todos |
| Reaccionar con un emoji (o quitar la reacción) | `reaccionar` | Todos, también los terceros |
| Mencionar en grupos (`@` + número) | `responder` | Todos |
| Foto común, video, sticker o documento | `enviar_archivo` (`como`) | Con permiso de archivos |
| Archivo de esta charla para otra persona registrada, con ficha y confirmación | `enviar_archivo_a` | Propietario |
| Nota de voz | `enviar_audio` | Si está prendido en Agente |
| Ubicación (pin en el mapa) | `enviar_ubicacion` | Equipo y Propietario |
| Tarjeta de contacto (vCard) | `enviar_contacto` | Equipo y Propietario |
| Encuesta (y enterarse de cada voto) | `enviar_encuesta` | Equipo y Propietario |
| Corregir lo que mandó (unos 15 minutos) | `editar_mensaje` | Equipo y Propietario |
| Borrar lo que mandó, para todos | `borrar_mensaje` | Equipo y Propietario |
| Ver más mensajes anteriores de la charla | `ampliar_contexto` | Todos (solo su charla) |
| Buscar en el historial por palabras o fechas | `buscar_mensajes` | Todos; otros chats, según el rol |

### Las marcas `M-n` y `S-n`

- Cada mensaje que le llega al agente trae su marca `M-n` (por ejemplo `[10:32 · M-1542] Ana: …`). Con ella cita o
  reacciona.
- Cada cosa que manda le devuelve `S-n`, que usa para editarla o borrarla.

El gateway traduce esas marcas al id de WhatsApp y **solo acepta las de la conversación en curso**: el agente no
puede reaccionar, citar ni borrar en otro chat. Editar y borrar valen solo para lo que mandó él.

### Fotos: ¿foto o documento?

| Cómo llega | Cuándo |
|---|---|
| **Foto** (por defecto, JPG o PNG) | Se ve en el chat, comprimida como cualquier foto de WhatsApp |
| **Documento** (`como: "documento"`) | Llega como archivo, en calidad original: planos, comprobantes, fotos para imprimir |
| **Video** | MP4, se ve en el chat |
| **Sticker** | Tiene que ser WebP |

## Lo que llega

| Evento | Qué hace el gateway |
|---|---|
| Mensajes y adjuntos | Los guarda, descarga el adjunto y saca su texto (transcripción, OCR) |
| Reacciones | Las guarda y se ven en la bandeja |
| Mensajes editados | Actualiza el texto y lo marca como editado |
| Mensajes borrados | Deja de mostrar el contenido ("Se eliminó este mensaje") |
| Votos en encuestas del agente | Le llegan al agente en esa charla: `[voto en tu encuesta] Ana eligió: Martes` |

Las instalaciones que ya existían reciben estos eventos solas: al arrancar, el gateway actualiza el webhook de cada
número una vez (WAHA reinicia la sesión, sin desvincular).

## Con el Propietario: toda la API

Con vos, el agente tiene además la herramienta `whatsapp`: acceso directo a la API de WAHA para todo lo demás.

- **Grupos**: crear, nombre, descripción, foto, participantes, admins, invitaciones, pedidos para entrar, quién
  puede escribir o editar la info.
- **Contactos**: foto de perfil, si un número tiene WhatsApp.
- **Chats**: mensajes anteriores, marcar como leído o no leído.
- **Estados/historias**: texto, foto, video y voz.
- **Etiquetas**: crear y asignar a chats.
- **Canales**: crear, buscar y seguir.
- **Presencia**: en línea o escribiendo.
- **Llamadas**: rechazarlas.
- **Mensajes de evento de calendario.**

Lo que dejaría al agente sin número (vincular, desvincular, cambiar el webhook) solo se hace en el panel.

## Cuidar el número

WhatsApp vigila sobre todo a los números nuevos que le escriben primero a gente que nunca les escribió. El gateway lo
cuida solo, para todas las instalaciones:

- **Ritmo como una persona**: marca leído, muestra "escribiendo…" un rato acorde al largo y recién ahí manda.
- **Mensajes en frío con tope**: a quien nunca escribió, como mucho 5 por día la primera semana del número y 15 la
  segunda (`frio_por_dia_nuevo`, `frio_por_dia_reciente`), además del ritmo suave de siempre. Lo que pasa el tope
  sale al día siguiente.
- **Contexto antes de responder**: cada corrida trae los últimos mensajes del chat como ya vistos (8 por defecto,
  `contexto_previos`; de las últimas 12 h, `contexto_horas`), con las respuestas del agente, y aparte los nuevos. Cada
  línea lleva nombre y rol de quien la escribió. Si entra un mensaje mientras procesa, `responder` no sale la primera
  vez: le muestra lo nuevo para que confirme o corrija (`revisar_antes_de_enviar`, prendido por defecto).
- **Historial a pedido**: si le refieren algo de antes o le falta contexto, el agente lo busca antes de responder.
  `ampliar_contexto` trae hasta 100 mensajes anteriores de la charla (o los anteriores a un `M-n`); `buscar_mensajes`
  busca por palabras (sin importar acentos ni mayúsculas) y/o fechas, hasta 30 resultados, y con `alrededor: M-n`
  muestra lo que se habló cerca. Lo controla el gateway: por defecto solo la charla en curso; otro chat solo si lo pide
  el Propietario; un Tercero ve solo su charla; en un grupo de un cliente, los chats de ese cliente; en un grupo sin
  cliente (un equipo interno), solo ese grupo. Lo que el número no guarda no aparece, y si se borró por antigüedad
  (`dias` de la política del número) lo avisa.
- **Ninguna respuesta queda escrita sin enviar**: `responder` y `no_responder` están siempre cargadas, en todos los
  roles. Si el agente termina un turno sin usar ninguna, el gateway se lo avisa una vez y él decide si contesta o deja el
  motivo (`insistir_sin_respuesta`, prendido por defecto).
- **Lo que no se atiende queda con su motivo**: si un mensaje no llega al agente (rol que no puede conversar, grupo
  apagado, solo menciones, filtro del grupo, número sin alta) se guarda por qué, y se ve en "Ver al agente". El
  Propietario también puede preguntárselo al agente (`mensajes_sin_atender`): persona, chat, hora y motivo, sin contenido.
- **Nunca en ráfaga a varios**: lo que sale sin que esa persona haya escrito en los últimos 15 minutos (avisos del
  sistema, difusiones, el agente escribiéndole a varios) va de a un destinatario por vez, con 60 a 150 s al azar entre
  uno y otro (`cadencia_min_seg`, `cadencia_max_seg`; nunca menos de 60). Si el mismo texto exacto ya le llegó a otra
  persona, sale con un saludo y el nombre de quien lo recibe. Responder en una charla activa no espera.
- **Avisos internos a uno solo**: los avisos del sistema (cuota de Claude, motores, errores) van por WhatsApp solo al
  Propietario principal (`propietario_principal`, o el más antiguo); con `avisos_destino = todos` van a todos, cada
  uno con su versión. El mismo aviso no se repite por WhatsApp en 6 horas (`avisos_repetir_horas`); en el panel queda.
- **Error 463**: es WhatsApp diciendo que ese número no puede iniciar charlas así. No se reintenta (cada intento
  empeora la reputación), por 72 h no sale ningún mensaje en frío desde ese número y el agente se entera en la
  charla para pedir que la persona escriba primero (con el link `wa.me`).
- **Agenda**: a quien da de alta el Propietario se lo agenda en el teléfono del número principal, como haría una
  persona (`agendar_contactos`, prendido por defecto).

## Mandar un archivo a otra persona

Cada chat está aislado: lo que el agente prepara en uno no se ve desde otro. `enviar_archivo_a` manda una copia de un
archivo de la charla a otra persona sin cambiar eso:

- Lo pide un Propietario (verificado) en un mensaje, nunca una rutina, un trabajo ni un aviso.
- Va a una persona registrada y activa, elegida por nombre. No acepta números escritos ni grupos.
- El sistema manda una ficha: archivo, fecha, tamaño, destinatario y los datos personales que declara el agente
  (o "sin revisar"). Sale recién con el sí de quien lo pidió, en esa charla y después de la ficha. Vence a las 24 horas.
- Al confirmar se vuelven a mirar el rol, el destino y la copia: si algo cambió, no sale y hay que pedirlo de nuevo.
- Queda en la auditoría quién, qué (nombre, tamaño y huella SHA-256), a quién, cuándo y si se entregó. Sin el contenido.
- Detectar datos personales depende del agente. Los chats privados de los Propietarios comparten carpeta: mirá el nombre
  y la fecha del archivo en la ficha. Lo que ya se envió no se puede recuperar con seguridad.

## Informes que una persona pide sola

Para lo que se repite (la misma lista, cada vez de otro evento), un Propietario puede habilitar a **una persona**, no a
su rol, para que lo pida por su chat privado sin aprobación cada vez (`informes`):

- El informe es una consulta fija a un conector de solo lectura, con columnas fijas. Quien pide solo elige de una lista
  (por ejemplo, el evento). Si la respuesta trae otras columnas o llega cortada, no sale.
- Crear el informe y dar el permiso piden ficha y un sí posterior del Propietario que lo pidió. Desde el panel no se dan.
- El pedido tiene que ser un mensaje de esa persona, en su privado y desde el número con el que se le dio el permiso. El
  archivo lo arma el sistema y va siempre a ese número; su charla no gana acceso al conector.
- Hay un tope por día (20 si no se dice otra cosa). Al pasarlo se corta hasta el día siguiente y se le avisa, una vez,
  a quien dio el permiso.
- Lo quita cualquier Propietario en el momento, y frena lo que estaba en cola. Deja de valer si la persona cambia de
  número o de rol, o se da de baja.
- Cada entrega queda registrada (quién, qué, cuándo, cuántas filas), sin el contenido. La copia se borra al salir.
- Prueba que el mensaje salió de su WhatsApp, no quién tenía el teléfono. Lo que ya recibió no se puede recuperar.

## La bandeja del panel

**Panel → Bandeja** muestra todas las conversaciones como en WhatsApp:

- **Fotos y stickers** a la vista, con un visor a pantalla completa.
- **Audios y videos** con su reproductor, y la transcripción desplegable.
- **PDF** con vista previa dentro del panel y botón para descargar.
- **Cualquier otro archivo** (zip, Excel, Word…) como tarjeta con nombre, peso y **Descargar**.
- **Encuestas** del agente con cada opción, su barra, el conteo y quién votó (el último voto de cada persona es el
  que vale; en grupos el nombre sale aunque WhatsApp mande el voto con el id anónimo de la persona).
- **Ubicaciones** (con link al mapa) y **contactos** que mandó el agente, como tarjeta.
- Reacciones, "editado" y "Se eliminó este mensaje".

Cómo llegan los adjuntos al agente:

- WAHA baja cada archivo apenas llega (es su valor por defecto: no hace falta ninguna variable). Si el evento
  avisa que hay un archivo pero viene sin él, Superagent se lo vuelve a pedir a WAHA; si tampoco puede, el adjunto
  queda como "no se pudo descargar" con el motivo, y el agente lo ve así.
- El archivo se baja a disco por partes, sin pasar entero por memoria. Tope por archivo: el de WhatsApp (2 GB);
  se baja con `SUPERAGENT_ADJUNTO_MAX_MB`. No se baja si el disco quedaría con menos de 512 MB libres.
- El agente recibe el archivo en su carpeta y su texto (transcripción, OCR) también cuando llega a mitad de una
  respuesta, y cuando lo trae con ampliar_contexto o buscar_mensajes (los de los últimos 10 mensajes con archivo).

Seguridad de los adjuntos:

- Solo se muestran en la página los tipos que el navegador no puede ejecutar: fotos sin SVG, audio, video y PDF.
  Todo lo demás, incluido un SVG o un HTML, se descarga y nunca corre dentro del panel.
- Cada archivo sale con una política de contenido que no deja ejecutar scripts.
- Los archivos piden sesión y no quedan guardados en la caché del navegador.
