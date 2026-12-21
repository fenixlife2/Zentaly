import type { BusinessSettings, PrinterBrand, PrinterConfig, PrinterProtocol, SaleRecord } from '../types.ts';

export type PrinterIntegrationMode =
  | 'INTERNAL_DIRECT'
  | 'HYBRID_DRIVER_MAY_BE_NEEDED'
  | 'DRIVER_REQUIRED';

export interface OfficialUrlLink {
  label: string;
  url: string;
  note: string;
}

export interface PrinterCatalogEntry {
  brand: PrinterBrand;
  brandLabel: string;
  shortName: string;
  manufacturer: string;
  isFiscal: boolean;
  protocol: PrinterProtocol;
  protocolLabel: string;
  defaultBaudRate: number;
  dataBits: 7 | 8;
  parity: 'none' | 'even' | 'odd';
  stopBits: 1 | 2;
  defaultTcpPort: number;
  paperWidthMm: 80 | 58;
  printableWidthMm: number;
  columnsPerLine: number;
  dpi: number;
  hasAutoCutter: boolean;
  feedLinesAfter: number;
  codepage: 'WPC1252' | 'PC850' | 'ASCII';
  referenceImage?: string;
  connectionModes: ('USB_SERIAL' | 'RED_IP')[];
  integrationMode: PrinterIntegrationMode;
  integrationLabel: string;
  autoSerialSupported: boolean;
  autoSerialNote: string;
  manualSerialAllowed: boolean;
  summary: string;
  printQualityTips: string[];
  driverSteps: string[];
  officialUrls: OfficialUrlLink[];
}

export const PRINTER_CATALOG: PrinterCatalogEntry[] = [
  {
    brand: 'BIXOLON_SRP812',
    brandLabel: 'Bixolon SRP-812 (Fiscal TFHKA)',
    shortName: 'Bixolon SRP-812',
    manufacturer: 'The Factory HKA / Bixolon',
    isFiscal: true,
    protocol: 'TFHKA',
    protocolLabel: 'TFHKA Directo (STX/ETX/LRC)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'even',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 180,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/bixolon_srp812_fiscal_1797782861127.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'INTERNAL_DIRECT',
    integrationLabel: 'Interna Directa (Sin SDK)',
    autoSerialSupported: true,
    autoSerialNote:
      'Sí es factible: envía consulta real ENQ y comando S1 (estado y registro fiscal) para leer el serial de máquina automáticamente cuando responde por puerto serial/COM.',
    manualSerialAllowed: true,
    summary: 'Estándar fiscal más usado en Venezuela. Compatible por WebSerial directo (9600 8E1) o convertidor Ethernet-Serial.',
    printQualityTips: [
      'Use rollo térmico 80mm de buena sensibilidad y verifique que la cara térmica dé hacia el cabezal.',
      'Mantenga el ancho de papel configurado en 80mm (72mm útiles / 48 caracteres).',
    ],
    driverSteps: [
      'Conecte la Bixolon SRP-812 por cable USB o Serial RS-232 y enciéndala hasta que el LED de alimentación quede fijo.',
      'Si el navegador muestra el puerto USB/COM en "Iniciar Prueba de Conexión", selecciónelo: no necesita instalar ningún SDK adicional.',
      'Si Windows NO detecta un puerto COM virtual al conectar por USB, instale el driver oficial de puerto serial virtual (Bixolon / TFHKA) desde los enlaces inferiores.',
      'Asegúrese de cerrar cualquier otro spooler fiscal (ej. Super Spooler) antes de probar, ya que solo una aplicación puede ocupar el puerto COM a la vez.',
      'Si el cable o adaptador no devuelve la trama S1, ingrese el serial fiscal impreso en el precinto/etiqueta (ej. Z1B8014923) de forma manual.',
    ],
    officialUrls: [
      {
        label: 'The Factory HKA (Portal Oficial Venezuela)',
        url: 'https://thefactoryhka.com',
        note: 'Fichas técnicas, soporte de homologación SENIAT y utilitarios fiscales.',
      },
      {
        label: 'Bixolon (Drivers POS Oficiales)',
        url: 'https://www.bixolon.com',
        note: 'Paquete oficial de drivers USB/Serial Virtual COM para la serie SRP.',
      },
      {
        label: 'Super Spooler Fiscal VE',
        url: 'https://spoolerfiscal.com.ve',
        note: 'Referencia de spooler para entornos Windows que comparten la impresora en red local.',
      },
    ],
  },
  {
    brand: 'BIXOLON_SRP350',
    brandLabel: 'Bixolon SRP-350 / SRP-350II (Fiscal TFHKA)',
    shortName: 'Bixolon SRP-350',
    manufacturer: 'The Factory HKA / Bixolon',
    isFiscal: true,
    protocol: 'TFHKA',
    protocolLabel: 'TFHKA Directo (STX/ETX/LRC)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'even',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 180,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/bixolon_srp350_fiscal_1797782862563.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'INTERNAL_DIRECT',
    integrationLabel: 'Interna Directa (Sin SDK)',
    autoSerialSupported: true,
    autoSerialNote:
      'Sí es factible por puerto serial/COM mediante comando TFHKA S1. En unidades antiguas con memoria auditiva cerrada puede requerir carga manual del serial.',
    manualSerialAllowed: true,
    summary: 'Muy extendida en comercios y ferreterías en Venezuela bajo protocolo The Factory HKA.',
    printQualityTips: [
      'Rollo térmico 80mm estándar (máx. 83mm de diámetro).',
      'En impresión desde navegador seleccione Márgenes: Ninguno y Escala: 100%.',
    ],
    driverSteps: [
      'Verifique que la impresora esté encendida con papel térmico 80mm y tapa cerrada.',
      'Use Google Chrome o Microsoft Edge en PC para enlazar el puerto COM directo desde el navegador sin SDK.',
      'Si utiliza adaptador USB-a-Serial o conexión USB nativa y no aparece puerto COM en el selector, instale el driver POS de Bixolon.',
      'Cierre otros programas de facturación que bloqueen el puerto COM y ejecute la prueba.',
    ],
    officialUrls: [
      {
        label: 'The Factory HKA (Soporte Oficial)',
        url: 'https://thefactoryhka.com',
        note: 'Documentación oficial y guías de configuración fiscal VE.',
      },
      {
        label: 'Bixolon (Drivers POS Oficiales)',
        url: 'https://www.bixolon.com',
        note: 'Drivers oficiales USB-Serial Virtual COM para Windows.',
      },
    ],
  },
  {
    brand: 'THE_FACTORY_HKA80',
    brandLabel: 'The Factory HKA-80 (Fiscal)',
    shortName: 'HKA-80 Fiscal',
    manufacturer: 'The Factory HKA',
    isFiscal: true,
    protocol: 'TFHKA',
    protocolLabel: 'TFHKA Directo (STX/ETX/LRC)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'even',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 203,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/the_factory_hka80_fiscal_1797782862452.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'INTERNAL_DIRECT',
    integrationLabel: 'Interna Directa (Sin SDK)',
    autoSerialSupported: true,
    autoSerialNote:
      'Sí es factible: responde a trama S1 con número de registro/serial de máquina fiscal en conexiones USB-Serial directas.',
    manualSerialAllowed: true,
    summary: 'Impresora fiscal de alta velocidad 80mm de The Factory HKA con interfaz serial y Ethernet opcional.',
    printQualityTips: [
      'Rollo térmico 80mm con área imprimible de 72mm (48 columnas).',
      'Evite limpiar el cabezal con objetos metálicos; use alcohol isopropílico si salen líneas blancas.',
    ],
    driverSteps: [
      'Conecte la HKA-80 por cable USB (modo CDC/Virtual COM) o cable de red LAN si posee módulo Ethernet.',
      'Pulse "Iniciar Prueba de Conexión" para ejecutar el saludo ENQ y lectura S1 sin descargar SDK.',
      'Si la PC no lista el puerto COM en el navegador, verifique en el Administrador de Dispositivos de Windows y descargue el driver TFHKA.',
      'Si usa conexión LAN, confirme la IP fija de la impresora y pruebe el socket TCP (puerto por defecto 9100).',
    ],
    officialUrls: [
      {
        label: 'The Factory HKA (Portal Oficial)',
        url: 'https://thefactoryhka.com',
        note: 'Soporte técnico, drivers USB-COM y manuales de HKA-80.',
      },
      {
        label: 'Super Spooler Fiscal VE',
        url: 'https://spoolerfiscal.com.ve',
        note: 'Alternativa de puente local cuando se opera en red con múltiples cajas Windows.',
      },
    ],
  },
  {
    brand: 'ACLAS_PP7F3',
    brandLabel: 'Aclas PP7F3 / PP9 / CR68F (Fiscal)',
    shortName: 'Aclas PP7F3 / PP9',
    manufacturer: 'Aclas / TFHKA VE',
    isFiscal: true,
    protocol: 'TFHKA',
    protocolLabel: 'TFHKA Compatible (STX/ETX/LRC)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'even',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 203,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/aclas_pp7f3_fiscal_1797782864933.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'HYBRID_DRIVER_MAY_BE_NEEDED',
    integrationLabel: 'Directa / Driver Cable USB Posible',
    autoSerialSupported: true,
    autoSerialNote:
      'Parcialmente factible: funciona con comando S1 en modelos con firmware TFHKA. Si su cable USB-RJ11 no devuelve el serial, introdúzcalo manualmente.',
    manualSerialAllowed: true,
    summary: 'Equipos fiscales Aclas de escritorio; suelen usar cable USB-RJ11 que requiere driver FTDI/Prolific en Windows.',
    printQualityTips: [
      'Asegure velocidad 9600 bps y paridad Par (8E1) para evitar caracteres corruptos.',
      'Mantenga el rollo ajustado sin holgura lateral.',
    ],
    driverSteps: [
      'Conecte el cable USB-Serial (o USB-RJ11) entre la impresora Aclas y la PC.',
      'Si no aparece un puerto COM en el selector del navegador, descargue e instale el controlador USB-Serial correspondiente al chip de su cable.',
      'Una vez visible el puerto COM en el sistema operativo, regrese aquí y ejecute "Iniciar Prueba de Conexión".',
      'Si el modelo no reporta el serial en la trama S1, registre manualmente el número de serial fiscal de la etiqueta SENIAT.',
    ],
    officialUrls: [
      {
        label: 'Saint de Venezuela (Utilitarios y Drivers Aclas)',
        url: 'https://saintnet.net',
        note: 'Utilitarios de comunicación serial y controladores para equipos Aclas en Venezuela.',
      },
      {
        label: 'Máquinas Fiscales (Manuales y Cables USB-RJ11)',
        url: 'https://maquinasfiscales.com',
        note: 'Guías de conexión y referencia de cables USB-RJ11 para Aclas PP7F3 / PP9.',
      },
    ],
  },
  {
    brand: 'PNP_PF220',
    brandLabel: 'PNP / Star PF-220 / PF-220DA (Fiscal)',
    shortName: 'PNP PF-220 / DA',
    manufacturer: 'PNP / Fiscal VE',
    isFiscal: true,
    protocol: 'TFHKA',
    protocolLabel: 'Serial Fiscal TFHKA / PNP',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'even',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 180,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/pnp_pf220_fiscal_1797782864444.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'HYBRID_DRIVER_MAY_BE_NEEDED',
    integrationLabel: 'Directa / Driver Fiscal Posible',
    autoSerialSupported: true,
    autoSerialNote:
      'Depende del firmware PF-220/PF-220DA: se intenta lectura S1 real; si no responde con el serial, deberá colocarlo manualmente.',
    manualSerialAllowed: true,
    summary: 'Impresoras fiscales matriciales y térmicas PNP PF-220A / PF-220DA usadas en ferreterías y repuestos.',
    printQualityTips: [
      'En equipos matriciales verifique el estado de la cinta y el papel continuo/rollo.',
      'Mantenga 9600 bps 8E1 para comunicación estable.',
    ],
    driverSteps: [
      'Verifique que el cable DB9/USB-Serial esté firme y la impresora en modo en línea.',
      'Si Windows muestra un dispositivo desconocido en el Administrador de Dispositivos, instale el driver fiscal PNP desde el enlace oficial inferior.',
      'Configure la velocidad en 9600 bps y cierre cualquier software antiguo antes de presionar "Iniciar Prueba de Conexión".',
      'Si el firmware PF-220 solo responde ACK sin cadena de serial, complete el campo Serial Máquina Fiscal de forma manual.',
    ],
    officialUrls: [
      {
        label: 'Driver Fiscal Venezuela (PF-220A / PF-220DA)',
        url: 'https://www.driverfiscal.com',
        note: 'Controladores y referencias técnicas para modelos fiscales PNP en Venezuela.',
      },
    ],
  },
  {
    brand: 'HASAR_250F',
    brandLabel: 'Hasar SMH/PT-250F / 1120F (Fiscal)',
    shortName: 'Hasar PT-250F',
    manufacturer: 'Grupo Hasar',
    isFiscal: true,
    protocol: 'HASAR',
    protocolLabel: 'Hasar Fiscal (STX/SEQ/CMD/ETX/BCC)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 1600,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 203,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/hasar_250f_fiscal_clean_1797782894460.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'HYBRID_DRIVER_MAY_BE_NEEDED',
    integrationLabel: 'Directa LAN/Serial · Driver Oficial Disponible',
    autoSerialSupported: true,
    autoSerialNote:
      'Sí es factible: consulta GetInitData (0x73) y StatusRequest (0x2A). En modelos 2G con seguridad TLS o puente propietario puede requerirse el driver oficial de Hasar y carga manual del serial.',
    manualSerialAllowed: true,
    summary: 'Impresora fiscal Hasar con protocolo de paquetes STX/SEQ/ETX y soporte TCP/IP (puerto 1600) o serial 9600 8N1.',
    printQualityTips: [
      'En conexión Ethernet use el puerto TCP 1600 (no 9100).',
      'Papel térmico 80mm estándar con corte automático.',
    ],
    driverSteps: [
      'Si su Hasar PT-250F está en red local (Ethernet), seleccione "Red IP / LAN", ingrese su IP y use el puerto 1600.',
      'Si está conectada por USB, pruebe primero con WebSerial (sin SDK). Si Windows no crea puerto COM, descargue el driver oficial de Grupo Hasar.',
      'Para modelos Hasar que exijan servicio puente/IFDrivers, instálelo siguiendo la documentación oficial de Hasar.',
      'Si la respuesta no incluye el serial fiscal en texto plano, escríbalo manualmente desde la placa trasera del equipo.',
    ],
    officialUrls: [
      {
        label: 'Grupo Hasar — Repositorio Oficial Driver',
        url: 'https://github.com/grupohasar/HasarFiscalDriver',
        note: 'Controlador oficial y documentación de comunicación de Grupo Hasar.',
      },
      {
        label: 'Impresoras Fiscales (Referencia IFDrivers)',
        url: 'https://www.impresoras-fiscales.com',
        note: 'Guías técnicas y compatibilidad para equipos fiscales Hasar en Latinoamérica.',
      },
    ],
  },
  {
    brand: 'EPSON_TMU220F',
    brandLabel: 'Epson TM-U220F / TM-T88F (Fiscal)',
    shortName: 'Epson TM-U220F',
    manufacturer: 'Epson',
    isFiscal: true,
    protocol: 'EPSON_FISCAL',
    protocolLabel: 'Epson Fiscal / ESC-POS Status',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 40,
    dpi: 180,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/epson_tmu220f_fiscal_clean_1797782895201.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'DRIVER_REQUIRED',
    integrationLabel: 'Requiere Driver Puerto Virtual Epson',
    autoSerialSupported: false,
    autoSerialNote:
      'No siempre es factible vía navegador: la TM-U220F requiere Epson TM Virtual Port Driver para exponer USB como COM y su serial fiscal debe confirmarse o colocarse manualmente.',
    manualSerialAllowed: true,
    summary: 'Clásica impresora matricial de impacto Epson. Para USB nativo se recomienda instalar el TM Virtual Port Driver oficial.',
    printQualityTips: [
      'En matricial TM-U220 use ancho 40 columnas para evitar que las descripciones se monten sobre los precios.',
      'Reemplace el cartucho ERC-38 cuando la impresión pierda intensidad.',
    ],
    driverSteps: [
      'Descargue el "Epson TM Virtual Port Driver" desde el Centro de Soporte oficial de Epson.',
      'Ejecute el instalador como Administrador en Windows y conecte la impresora TM-U220F por USB.',
      'Abra la utilidad de asignación del Virtual Port Driver y asigne la impresora a un puerto COM libre (ej. COM4 o COM5).',
      'Regrese a esta pantalla, pulse "Iniciar Prueba de Conexión" y seleccione ese puerto COM para verificar comunicación real (DLE EOT).',
      'Ingrese manualmente el Serial de Máquina Fiscal impreso en el lateral/reporte Z del equipo.',
    ],
    officialUrls: [
      {
        label: 'Epson Support Center (TM Virtual Port Driver)',
        url: 'https://support.epson.net/',
        note: 'Descarga oficial de controladores y utilitario de puerto serial virtual para impresoras POS Epson.',
      },
      {
        label: 'Epson TM-U220II Series Support',
        url: 'https://epson.com/Support/Printers/Point-of-Sale/Epson-TM-U220II-Series/s/SPT_C31CJ14002',
        note: 'Página oficial de soporte, firmware y drivers de la familia Epson TM-U220.',
      },
    ],
  },
  {
    brand: 'BEMATECH_MP4000',
    brandLabel: 'Bematech MP-4000 TH FI (Fiscal)',
    shortName: 'Bematech MP-4000',
    manufacturer: 'Bematech / Elgin',
    isFiscal: true,
    protocol: 'BEMATECH',
    protocolLabel: 'Bematech Fiscal / Serial COM',
    defaultBaudRate: 115200,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 203,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/bematech_mp4000_fiscal_1797782879083.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'DRIVER_REQUIRED',
    integrationLabel: 'Requiere Driver Virtual COM / Spooler',
    autoSerialSupported: false,
    autoSerialNote:
      'La lectura automática de serial fiscal en Bematech MP-4000 suele requerir DLL/Spooler propietario del sistema operativo. Introduzca el serial fiscal de forma manual.',
    manualSerialAllowed: true,
    summary: 'Impresora térmica fiscal de alta velocidad; en Windows requiere driver USB-Serial Bematech para exponer el puerto COM.',
    printQualityTips: [
      'Asegure la velocidad correcta (115200 o 9600 bps) según la configuración de su puerto COM virtual.',
      'Papel térmico 80mm estándar con corte automático.',
    ],
    driverSteps: [
      'Descargue el driver USB / Virtual COM y manual técnico de Bematech desde los enlaces de soporte en Venezuela.',
      'Instale el controlador como Administrador y reinicie el equipo para que Windows cree el puerto COM virtual (velocidad 115200 o 9600 bps).',
      'Conecte la MP-4000 TH FI, enciéndala y verifique que no exista otro spooler fiscal ocupando el puerto.',
      'Ejecute "Iniciar Prueba de Conexión" y registre manualmente el serial fiscal SENIAT que figura en el reporte Z o precinto.',
    ],
    officialUrls: [
      {
        label: 'POS Venezuela (Soporte y Drivers Bematech)',
        url: 'https://posvenezuela.com',
        note: 'Manuales, soporte técnico y controladores USB/auditoría fiscal para Bematech en Venezuela.',
      },
      {
        label: 'POS Venezuela Tech (Recursos Bematech)',
        url: 'https://posvenezuela.tech',
        note: 'Guías prácticas de configuración y solución de puertos para MP-4000.',
      },
    ],
  },
  // ---------- Non-Fiscal Thermal Printers Added From User Photos ----------
  {
    brand: 'ROCCIA_RC8002',
    brandLabel: 'Roccia RC-8002 80mm (USB / WiFi / BT · Corte Auto)',
    shortName: 'Roccia RC-8002',
    manufacturer: 'Roccia',
    isFiscal: false,
    protocol: 'ESCPOS',
    protocolLabel: 'ESC/POS 80mm · WPC1252 · Corte Auto',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 203,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/assets/aistudio/IMG-20260616-WA0036_aba99b04.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'INTERNAL_DIRECT',
    integrationLabel: 'Interna Directa (Sin SDK)',
    autoSerialSupported: false,
    autoSerialNote:
      'No aplica serial fiscal SENIAT (impresora térmica no fiscal de 80mm para notas de entrega, cotizaciones y comandas).',
    manualSerialAllowed: false,
    summary:
      'Roccia RC-8002 de 80mm (203 DPI, 300 mm/s) con corte automático, ESC/POS, puertos USB y versión WiFi/Bluetooth. Perfil exacto: 72mm útiles, 48 columnas Fuente A, WPC1252 y corte parcial GS V 66 0.',
    printQualityTips: [
      'En Chrome/Edge al imprimir con diálogo: Tamaño de papel 80mm (o POS-80), Márgenes: Ninguno, Escala: 100%, y desactive "Encabezados y pies de página".',
      'Use rollo térmico 80mm × 0.06–0.08mm; el lado brillante/sensible debe quedar hacia abajo/frente al cabezal térmico.',
      'El perfil interno envía codificación WPC1252 (ESC t 16) para evitar símbolos raros en tildes (á, é, í, ó, ú) y la letra ñ.',
      'Para la versión WiFi/LAN, asigne una IP fija en su router y conecte por TCP puerto 9100; el corte automático (GS V 66 0) ya viene activado.',
      'Si la impresora está en Bluetooth Windows, vincúlela primero y seleccione el puerto COM saliente generado en el sistema.',
    ],
    driverSteps: [
      'Cargue el rollo térmico de 80mm (sin que quede torcido en las guías laterales), cierre la tapa con firmeza y encienda la Roccia RC-8002.',
      'Para probar por WiFi/LAN: seleccione "Red IP / LAN", coloque la IP impresa en el autotest (apague, mantenga presionado FEED y encienda para imprimir la hoja de configuración/IP) y use puerto 9100.',
      'Para probar por USB o Bluetooth (COM virtual): seleccione "USB / Serial COM" y pulse "Iniciar Prueba de Conexión".',
      'Imprima luego el "Ticket de Alineación (80mm)" para confirmar que las 48 columnas, los acentos (áéíóú/ñ) y el corte automático queden exactos.',
      'Si en Windows desea usar la cola del sistema (Imprimir Ticket), instale el driver POS-80 estándar o el instalador suministrado por su distribuidor Roccia y fije el tamaño de papel en 80×297mm.',
    ],
    officialUrls: [],
  },
  {
    brand: 'XPRINTER_XP58IIH',
    brandLabel: 'Xprinter XP-58IIH / Serie XP-58 58mm (No Fiscal)',
    shortName: 'Xprinter XP-58',
    manufacturer: 'Xprinter',
    isFiscal: false,
    protocol: 'ESCPOS',
    protocolLabel: 'ESC/POS 58mm · WPC1252 · Corte Manual',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 58,
    printableWidthMm: 48,
    columnsPerLine: 32,
    dpi: 203,
    hasAutoCutter: false,
    feedLinesAfter: 5,
    codepage: 'WPC1252',
    referenceImage: '/assets/aistudio/IMG-20260609-WA0046_c5d86fbf.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'HYBRID_DRIVER_MAY_BE_NEEDED',
    integrationLabel: 'Directa ESC/POS · Driver Oficial Disponible',
    autoSerialSupported: false,
    autoSerialNote:
      'No aplica serial fiscal SENIAT (impresora térmica compacta no fiscal de 58mm con barra de corte manual).',
    manualSerialAllowed: false,
    summary:
      'Xprinter XP-58IIH / Serie XP-58 de 58mm (LED POWER verde, STATUS rojo, botón FEED). Perfil exacto: 48mm útiles, 32 columnas Fuente A, avance de 5 líneas hasta la sierra y SIN comando de guillotina para evitar bloqueos o basura.',
    printQualityTips: [
      'MUY IMPORTANTE: este modelo NO tiene guillotina automática; el sistema omite el comando GS V y envía 5 líneas de avance (ESC d 5) para cortar limpio en la sierra metálica.',
      'Configure el ancho de papel en 58mm (48mm imprimibles / 32 caracteres por línea). Si el driver de Windows está en 80mm, el ticket saldrá cortado a la derecha.',
      'En el diálogo de impresión del navegador: Tamaño de papel 58mm (POS-58), Márgenes: Ninguno, Escala: 100%, y desactive "Encabezados y pies de página".',
      'Si el LED rojo STATUS parpadea o queda fijo, revise que la tapa esté cerrada por completo, que haya papel y que el rollo no sea más ancho de 58mm.',
      'Para imprimir un autotest y ver versión/velocidad (baudrate), apague la impresora, mantenga pulsado FEED y enciéndala 2 segundos.',
    ],
    driverSteps: [
      'Coloque un rollo térmico de 58mm (diámetro máx. 50mm) dejando salir ~2 cm de papel hacia afuera y cierre la tapa hasta escuchar clic.',
      'Verifique que el LED POWER (verde) quede encendido fijo y STATUS (rojo) apagado.',
      'Si conecta por USB en Windows y el navegador no lista puerto COM para WebSerial, descargue el controlador oficial Xprinter POS (serie XP-58IIH) desde xprintertech.com (sección Download → POS).',
      'Al instalar en Windows, elija el tamaño de papel POS-58 (48mm imprimibles) y evite dejarlo en Carta/A4 o 80mm.',
      'Ejecute "Iniciar Prueba de Conexión" y luego "Imprimir Ticket de Alineación (58mm)" para validar que las 32 columnas no se recorten.',
    ],
    officialUrls: [
      {
        label: 'Xprinter (Sitio Oficial — Descargas POS / XP-58IIH)',
        url: 'https://www.xprintertech.com',
        note: 'En el menú principal ingrese a Download → POS y seleccione XP-58IIH para el controlador oficial de Windows y herramientas de configuración.',
      },
    ],
  },
  {
    brand: 'GENERICA_TERMICA_80MM',
    brandLabel: 'Genérica Térmica 80mm ESC/POS (No Fiscal)',
    shortName: 'Térmica 80mm ESC/POS',
    manufacturer: 'Estándar ESC/POS (Epson / POS)',
    isFiscal: false,
    protocol: 'ESCPOS',
    protocolLabel: 'ESC/POS Directo (DLE EOT)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 80,
    printableWidthMm: 72,
    columnsPerLine: 48,
    dpi: 203,
    hasAutoCutter: true,
    feedLinesAfter: 4,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/generica_termica_80mm_1797782879074.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'INTERNAL_DIRECT',
    integrationLabel: 'Interna Directa (Sin SDK)',
    autoSerialSupported: false,
    autoSerialNote: 'No aplica serial fiscal (equipo no fiscal para notas de entrega, comandas y tickets internos).',
    manualSerialAllowed: false,
    summary: 'Ideal para notas de entrega no fiscales, cotizaciones y precuentas en papel térmico de 80mm por LAN (9100) o USB-Serial.',
    printQualityTips: [
      'En Chrome/Edge: papel 80mm, Márgenes: Ninguno, Escala: 100%, sin encabezados ni pies de página.',
      'Área útil de impresión calibrada a 72mm / 48 columnas Fuente A.',
    ],
    driverSteps: [
      'Si la impresora térmica tiene puerto Ethernet/WiFi, seleccione "Red IP / LAN", escriba su IP local y use el puerto 9100.',
      'Si se conecta por cable USB-Serial (COM virtual), pulse "Iniciar Prueba de Conexión" en Chrome/Edge para enviar DLE EOT 1.',
      'Si la impresora térmica solo expone cola de impresión Windows (USB Printing Support), también podrá imprimir tickets usando el diálogo del navegador desde el POS.',
    ],
    officialUrls: [],
  },
  {
    brand: 'GENERICA_TERMICA_58MM',
    brandLabel: 'Genérica Térmica 58mm ESC/POS (No Fiscal)',
    shortName: 'Térmica 58mm ESC/POS',
    manufacturer: 'Estándar ESC/POS (Mini Térmica)',
    isFiscal: false,
    protocol: 'ESCPOS',
    protocolLabel: 'ESC/POS Directo (DLE EOT)',
    defaultBaudRate: 9600,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    defaultTcpPort: 9100,
    paperWidthMm: 58,
    printableWidthMm: 48,
    columnsPerLine: 32,
    dpi: 203,
    hasAutoCutter: false,
    feedLinesAfter: 5,
    codepage: 'WPC1252',
    referenceImage: '/src/assets/images/generica_termica_58mm_1797782881217.jpg',
    connectionModes: ['USB_SERIAL', 'RED_IP'],
    integrationMode: 'INTERNAL_DIRECT',
    integrationLabel: 'Interna Directa (Sin SDK)',
    autoSerialSupported: false,
    autoSerialNote: 'No aplica serial fiscal (ticket compacto de 58mm para control interno / no fiscal).',
    manualSerialAllowed: false,
    summary: 'Mini impresoras térmicas compactas de 58mm para cajas auxiliares o despacho rápido no fiscal.',
    printQualityTips: [
      'Ancho calibrado a 48mm útiles / 32 columnas y corte manual (sin comando de guillotina).',
      'En Chrome/Edge: papel 58mm, Márgenes: Ninguno, Escala: 100%.',
    ],
    driverSteps: [
      'Conecte la impresora 58mm por USB o red local (puerto TCP 9100 si cuenta con Ethernet/WiFi).',
      'Ejecute "Iniciar Prueba de Conexión" para verificar respuesta real del comando de estado ESC/POS (DLE EOT 1).',
      'Si no soporta WebSerial en el navegador actual, use la impresión directa del sistema al emitir Notas de Entrega o Tickets.',
    ],
    officialUrls: [],
  },
];

export function getCatalogEntry(brand: PrinterBrand): PrinterCatalogEntry {
  return PRINTER_CATALOG.find((c) => c.brand === brand) || PRINTER_CATALOG[0];
}

// ---------- Binary Protocol Frame Builders (Real Hardware Packets) ----------

const STX = 0x02;
const ETX = 0x03;
const ENQ = 0x05;

export function buildTfhkaEnq(): Uint8Array {
  return new Uint8Array([ENQ]);
}

export function buildTfhkaFrame(commandPayload: string): Uint8Array {
  const payloadBytes = new Uint8Array(commandPayload.length);
  for (let i = 0; i < commandPayload.length; i++) {
    payloadBytes[i] = commandPayload.charCodeAt(i) & 0xff;
  }
  const frame = new Uint8Array(payloadBytes.length + 3);
  frame[0] = STX;
  frame.set(payloadBytes, 1);
  frame[frame.length - 2] = ETX;

  // LRC = XOR of all bytes AFTER STX through ETX inclusive
  let lrc = 0;
  for (let i = 1; i <= frame.length - 2; i++) {
    lrc ^= frame[i];
  }
  frame[frame.length - 1] = lrc & 0xff;
  return frame;
}

export function buildHasarFrame(cmdByte: number, seq = 0x20): Uint8Array {
  const body = new Uint8Array([STX, seq & 0x7f, cmdByte & 0xff, ETX]);
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    sum = (sum + body[i]) & 0xffff;
  }
  const bccHex = sum.toString(16).toUpperCase().padStart(4, '0');
  const frame = new Uint8Array(body.length + 4);
  frame.set(body, 0);
  for (let i = 0; i < 4; i++) {
    frame[body.length + i] = bccHex.charCodeAt(i);
  }
  return frame;
}

export function buildEscPosStatusQuery(): Uint8Array {
  // Real-time status transmission: DLE EOT 1
  return new Uint8Array([0x10, 0x04, 0x01]);
}

export function buildBematechStatusQuery(): Uint8Array {
  // Bematech status / version inquiry ESC 0xFE / fallback DLE EOT 1
  return new Uint8Array([0x1b, 0xfe, 0x10, 0x04, 0x01]);
}

export function getProbeFramesForProtocol(protocol: PrinterProtocol): { label: string; bytes: Uint8Array }[] {
  switch (protocol) {
    case 'TFHKA':
      return [
        { label: 'ENQ Handshake (0x05)', bytes: buildTfhkaEnq() },
        { label: 'TFHKA S1 (Estado y Serial Fiscal)', bytes: buildTfhkaFrame('S1') },
        { label: 'TFHKA S5 (Registro de Máquina / RIF)', bytes: buildTfhkaFrame('S5') },
      ];
    case 'HASAR':
      return [
        { label: 'Hasar GetInitData (0x73)', bytes: buildHasarFrame(0x73, 0x20) },
        { label: 'Hasar StatusRequest (0x2A)', bytes: buildHasarFrame(0x2a, 0x21) },
      ];
    case 'EPSON_FISCAL':
      return [{ label: 'Epson Real-Time Status (DLE EOT 1)', bytes: buildEscPosStatusQuery() }];
    case 'BEMATECH':
      return [{ label: 'Bematech Status Inquiry (ESC FE / DLE EOT)', bytes: buildBematechStatusQuery() }];
    case 'ESCPOS':
    default:
      return [{ label: 'ESC/POS Real-Time Status (DLE EOT 1)', bytes: buildEscPosStatusQuery() }];
  }
}

// ---------- Real ESC/POS Binary Ticket & Alignment Test Generator ----------

const WPC1252_EXTRA: Record<string, number> = {
  '€': 0x80,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '¡': 0xa1,
  '¢': 0xa2,
  '£': 0xa3,
  '°': 0xb0,
  '·': 0xb7,
  '¿': 0xbf,
  'Á': 0xc1,
  'É': 0xc9,
  'Í': 0xcd,
  'Ñ': 0xd1,
  'Ó': 0xd3,
  'Ú': 0xda,
  'Ü': 0xdc,
  'á': 0xe1,
  'é': 0xe9,
  'í': 0xed,
  'ñ': 0xf1,
  'ó': 0xf3,
  'ú': 0xfa,
  'ü': 0xfc,
};

export function encodeWpc1252(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      out.push(code);
    } else if (code === 0x0a || code === 0x0d) {
      out.push(code);
    } else if (WPC1252_EXTRA[ch] !== undefined) {
      out.push(WPC1252_EXTRA[ch]);
    } else if (code >= 0xa0 && code <= 0xff) {
      out.push(code);
    } else {
      // Safe ASCII fallback so thermal printers never output garbage UTF-8 bytes
      out.push(0x20);
    }
  }
  return new Uint8Array(out);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const res = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    res.set(p, offset);
    offset += p.length;
  }
  return res;
}

function wrapText(text: string, width: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      if (w.length <= width) {
        current = w;
      } else {
        for (let i = 0; i < w.length; i += width) {
          lines.push(w.slice(i, i + width));
        }
      }
    } else if (current.length + 1 + w.length <= width) {
      current += ' ' + w;
    } else {
      lines.push(current);
      if (w.length <= width) {
        current = w;
      } else {
        current = '';
        for (let i = 0; i < w.length; i += width) {
          const chunk = w.slice(i, i + width);
          if (chunk.length === width && i + width < w.length) lines.push(chunk);
          else current = chunk;
        }
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function pairLine(left: string, right: string, width: number): string {
  const r = right.slice(0, width);
  const maxLeft = Math.max(0, width - r.length - 1);
  const l = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, width - l.length - r.length);
  return l + ' '.repeat(spaces) + r;
}

function escPosHeader(entry: PrinterCatalogEntry, printer?: PrinterConfig): Uint8Array {
  const codepage = printer?.codepage || entry.codepage;
  const parts: Uint8Array[] = [
    new Uint8Array([0x1b, 0x40]), // ESC @ Initialize
    new Uint8Array([0x1b, 0x4d, 0x00]), // ESC M 0 Font A (crisp 12x24)
  ];
  if (codepage === 'WPC1252') {
    parts.push(new Uint8Array([0x1b, 0x74, 0x10])); // ESC t 16 (WPC1252)
  } else if (codepage === 'PC850') {
    parts.push(new Uint8Array([0x1b, 0x74, 0x02])); // ESC t 2 (PC850)
  }
  return concatBytes(parts);
}

function escPosFinish(entry: PrinterCatalogEntry, printer?: PrinterConfig): Uint8Array {
  const feedLines = printer?.feedLinesAfter ?? entry.feedLinesAfter;
  const hasAutoCutter = printer?.hasAutoCutter ?? entry.hasAutoCutter;
  const parts: Uint8Array[] = [
    new Uint8Array([0x1b, 0x64, Math.min(Math.max(feedLines, 2), 10)]), // ESC d n (feed lines)
  ];
  if (hasAutoCutter) {
    // GS V 66 0 = Partial cut with feed (Roccia RC-8002 / 80mm cutters)
    parts.push(new Uint8Array([0x1d, 0x56, 0x42, 0x00]));
  }
  return concatBytes(parts);
}

export function buildEscPosReceiptBytes(
  sale: SaleRecord,
  settings: BusinessSettings,
  entry: PrinterCatalogEntry,
  printer?: PrinterConfig,
): Uint8Array {
  const cols = printer?.columnsPerLine || entry.columnsPerLine;
  const hr = '-'.repeat(cols);
  const dhr = '='.repeat(cols);
  const line = (s: string) => encodeWpc1252(s + '\n');
  const alignCenter = new Uint8Array([0x1b, 0x61, 0x01]);
  const alignLeft = new Uint8Array([0x1b, 0x61, 0x00]);
  const boldOn = new Uint8Array([0x1b, 0x45, 0x01]);
  const boldOff = new Uint8Array([0x1b, 0x45, 0x00]);
  const parts: Uint8Array[] = [escPosHeader(entry, printer)];

  // Header
  parts.push(alignCenter, boldOn);
  parts.push(line(sale.isFiscal ? 'SENIAT' : 'DOCUMENTO NO FISCAL'));
  for (const wl of wrapText(settings.companyName, cols)) parts.push(line(wl));
  parts.push(boldOff);
  parts.push(line(`RIF: ${settings.companyRif}`));
  for (const wl of wrapText(settings.companyAddress, cols)) parts.push(line(wl));
  if (settings.companyPhone) parts.push(line(`Tel: ${settings.companyPhone}`));
  parts.push(alignLeft, line(dhr));

  // Doc meta
  const docTitle =
    sale.documentKind === 'FACTURA_FISCAL'
      ? 'FACTURA FISCAL'
      : sale.documentKind === 'COTIZACION'
      ? 'COTIZACION'
      : 'NOTA DE ENTREGA';
  parts.push(boldOn, line(pairLine(docTitle, sale.invoiceNumber, cols)), boldOff);
  if (sale.isFiscal && sale.controlNumber) {
    parts.push(line(pairLine('N. Control:', sale.controlNumber, cols)));
  }
  const dateStr = new Date(sale.date).toLocaleString('es-VE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  parts.push(line(pairLine('Fecha:', dateStr, cols)));
  for (const wl of wrapText(`Cliente: ${sale.clientName}`, cols)) parts.push(line(wl));
  parts.push(line(`RIF/CI: ${sale.clientRif}`));
  parts.push(line(pairLine('Tasa BCV:', `${sale.exchangeRateUsed.toFixed(2)} Bs/$`, cols)));
  parts.push(line(hr));

  // Items
  parts.push(boldOn, line(pairLine('DESCRIPCION', 'TOTAL', cols)), boldOff);
  parts.push(line(hr));
  for (const item of sale.items) {
    const tag = item.taxType === 'exempt_0' ? ' (E)' : ' (G)';
    for (const wl of wrapText(item.name + tag, cols)) {
      parts.push(line(wl));
    }
    const qtyDesc = `${item.quantity} ${item.unitCode} x $${item.unitPriceUsd.toFixed(2)}`;
    const totStr = `$${item.totalUsd.toFixed(2)}`;
    parts.push(line(pairLine(qtyDesc, totStr, cols)));
  }

  // Totals
  parts.push(line(hr));
  parts.push(line(pairLine('Subtotal:', `$${sale.subtotalUsd.toFixed(2)}`, cols)));
  if (sale.discountUsd > 0) {
    parts.push(line(pairLine('Descuento:', `-$${sale.discountUsd.toFixed(2)}`, cols)));
  }
  if (sale.exemptBaseUsd > 0) {
    parts.push(line(pairLine('Exento (E):', `$${sale.exemptBaseUsd.toFixed(2)}`, cols)));
  }
  parts.push(line(pairLine('Base Imp. 16%:', `$${sale.taxableBase16Usd.toFixed(2)}`, cols)));
  parts.push(line(pairLine('IVA 16%:', `$${sale.iva16Usd.toFixed(2)}`, cols)));
  if (sale.igtf3Usd > 0) {
    parts.push(line(pairLine('IGTF 3%:', `$${sale.igtf3Usd.toFixed(2)}`, cols)));
  }
  parts.push(line(dhr));
  parts.push(boldOn);
  parts.push(line(pairLine('TOTAL USD:', `$${sale.totalUsd.toFixed(2)}`, cols)));
  parts.push(line(pairLine('TOTAL BS:', `${sale.totalVes.toFixed(2)} Bs`, cols)));
  parts.push(boldOff);
  parts.push(line(hr));

  parts.push(alignCenter);
  parts.push(line(`Pago: ${sale.paymentMethod.replace(/_/g, ' ')}`));
  parts.push(line(`Recibido: $${sale.amountReceivedUsd.toFixed(2)}  Vuelto: $${sale.changeUsd.toFixed(2)}`));
  parts.push(line(sale.isFiscal ? `MAQUINA: ${sale.fiscalPrinterSerial || printer?.serialNumber || 'N/A'}` : 'CONTROL INTERNO - NO FISCAL'));
  parts.push(line('Gracias por su compra!'));
  parts.push(alignLeft);
  parts.push(escPosFinish(entry, printer));

  return concatBytes(parts);
}

export function buildEscPosTestTicketBytes(
  entry: PrinterCatalogEntry,
  printerName?: string,
): Uint8Array {
  const cols = entry.columnsPerLine;
  const line = (s: string) => encodeWpc1252(s + '\n');
  const alignCenter = new Uint8Array([0x1b, 0x61, 0x01]);
  const alignLeft = new Uint8Array([0x1b, 0x61, 0x00]);
  const boldOn = new Uint8Array([0x1b, 0x45, 0x01]);
  const boldOff = new Uint8Array([0x1b, 0x45, 0x00]);

  // Alignment ruler: |1234567890...|<cols>|
  let rulerDigits = '';
  for (let i = 1; i <= cols; i++) rulerDigits += String(i % 10);
  const rulerBorder = '|' + '-'.repeat(Math.max(0, cols - 2)) + '|';

  const parts: Uint8Array[] = [
    escPosHeader(entry),
    alignCenter,
    boldOn,
    line('PRUEBA DE ALINEACION'),
    line(entry.shortName.toUpperCase()),
    boldOff,
    line(printerName || entry.brandLabel),
    alignLeft,
    line('='.repeat(cols)),
    line(pairLine('Papel / Util:', `${entry.paperWidthMm}mm / ${entry.printableWidthMm}mm`, cols)),
    line(pairLine('Columnas:', `${cols} (Fuente A)`, cols)),
    line(pairLine('Resolucion:', `${entry.dpi} DPI`, cols)),
    line(pairLine('Guillotina:', entry.hasAutoCutter ? 'AUTO (GS V 66)' : 'MANUAL (SIN CUT)', cols)),
    line(pairLine('Codificacion:', entry.codepage, cols)),
    line('-'.repeat(cols)),
    line('Regla ancho real:'),
    line(rulerBorder),
    line(rulerDigits),
    line(rulerBorder),
    line('Acentos WPC1252: á é í ó ú ñ Ñ'),
    line('Simbolos: $ € % ° # ¿? ¡!'),
    line(pairLine('IZQUIERDA OK', 'DERECHA OK', cols)),
    line('='.repeat(cols)),
    alignCenter,
    line(entry.hasAutoCutter ? 'Debe cortar aqui automaticamente' : 'Avanza hasta la sierra manual'),
    line(new Date().toLocaleString('es-VE')),
    alignLeft,
    escPosFinish(entry),
  ];

  return concatBytes(parts);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

export function bytesToPrintableAscii(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
    .join('');
}

export function parseFiscalSerialFromBytes(bytes: Uint8Array, protocol: PrinterProtocol): string | undefined {
  if (!bytes || bytes.length < 6) return undefined;
  if (protocol === 'ESCPOS') return undefined;

  const text = bytesToPrintableAscii(bytes);
  const veFiscalSerialRegex = /\b(Z[A-Z0-9]{2}\d{6,8}|[A-Z]{2,3}\d{7,10})\b/;
  const directMatch = text.match(veFiscalSerialRegex);
  if (directMatch && directMatch[1]) {
    return directMatch[1];
  }

  if (protocol === 'HASAR') {
    const parts = Array.from(bytes)
      .map((b) => (b === 0x1c ? '|' : b >= 32 && b <= 126 ? String.fromCharCode(b) : ''))
      .join('')
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    const candidate = parts.find((p) => /^[A-Z0-9]{8,12}$/.test(p) && /[A-Z]/.test(p) && /\d/.test(p));
    if (candidate) return candidate;
  }

  return undefined;
}

// ---------- Browser WebSerial Real Hardware Probe & Raw Sender ----------

export type SerialProbeStatus =
  | 'CONECTADA'
  | 'SIN_RESPUESTA'
  | 'CANCELADO'
  | 'ERROR_PERMISOS'
  | 'ERROR_PUERTO'
  | 'NO_SOPORTADO';

export interface SerialProbeResult {
  ok: boolean;
  status: SerialProbeStatus;
  message: string;
  rawHex?: string;
  rawAscii?: string;
  detectedSerial?: string;
  serialAutoDetected: boolean;
  portLabel?: string;
  logs: string[];
}

interface SerialPortInfoLike {
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialPortLike {
  getInfo?: () => SerialPortInfoLike;
  open: (options: {
    baudRate: number;
    dataBits?: number;
    parity?: 'none' | 'even' | 'odd';
    stopBits?: number;
  }) => Promise<void>;
  close: () => Promise<void>;
  readable?: { getReader: () => { read: () => Promise<{ value?: Uint8Array; done: boolean }>; cancel: () => Promise<void>; releaseLock: () => void } } | null;
  writable?: { getWriter: () => { write: (data: Uint8Array) => Promise<void>; releaseLock: () => void } } | null;
}

interface NavigatorSerialLike {
  requestPort: () => Promise<SerialPortLike>;
}

function getNavigatorSerial(): NavigatorSerialLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as unknown as { serial?: NavigatorSerialLike };
  return nav.serial || null;
}

export function isWebSerialSupportedInBrowser(): boolean {
  return Boolean(getNavigatorSerial());
}

export async function sendRawBytesViaWebSerial(
  entry: PrinterCatalogEntry,
  bytes: Uint8Array,
  options?: { baudRate?: number; parity?: 'none' | 'even' | 'odd' },
): Promise<{ ok: boolean; message: string }> {
  const serial = getNavigatorSerial();
  if (!serial) {
    return {
      ok: false,
      message:
        'WebSerial no está disponible en este navegador o iframe. Abra la app en Chrome/Edge de escritorio o use conexión por Red IP / LAN (TCP 9100).',
    };
  }
  let port: SerialPortLike | null = null;
  try {
    port = await serial.requestPort();
    await port.open({
      baudRate: options?.baudRate || entry.defaultBaudRate,
      dataBits: entry.dataBits,
      parity: options?.parity || entry.parity,
      stopBits: entry.stopBits,
    });
    if (!port.writable) {
      return { ok: false, message: 'El puerto serial se abrió sin canal de escritura válido.' };
    }
    const writer = port.writable.getWriter();
    try {
      await writer.write(bytes);
    } finally {
      writer.releaseLock();
    }
    return {
      ok: true,
      message: `Se enviaron ${bytes.length} bytes ESC/POS a ${entry.shortName} (${entry.paperWidthMm}mm, ${entry.columnsPerLine} col, ${entry.hasAutoCutter ? 'con corte automático' : 'corte manual'}).`,
    };
  } catch (err) {
    const e = err as { name?: string; message?: string };
    if (e?.name === 'NotFoundError') {
      return { ok: false, message: 'Envío cancelado: no se seleccionó ningún puerto USB/Serial.' };
    }
    if (e?.name === 'SecurityError') {
      return {
        ok: false,
        message: 'El iframe o navegador bloqueó WebSerial (SecurityError). Abra en Chrome/Edge directo o imprima por Red IP / diálogo del navegador.',
      };
    }
    return { ok: false, message: `Error al enviar por puerto serial: ${e?.message || String(err)}` };
  } finally {
    if (port) {
      try {
        await port.close();
      } catch {
        // ignore
      }
    }
  }
}

async function readWithTimeout(
  reader: { read: () => Promise<{ value?: Uint8Array; done: boolean }>; cancel: () => Promise<void> },
  timeoutMs: number,
): Promise<Uint8Array> {
  const collected: number[] = [];
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = Math.max(50, deadline - Date.now());
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<'TIMEOUT'>((resolve) => {
      timerId = setTimeout(() => resolve('TIMEOUT'), remaining);
    });

    const outcome = await Promise.race([
      reader.read().then((res) => ({ kind: 'DATA' as const, res })),
      timeoutPromise.then(() => ({ kind: 'TIMEOUT' as const })),
    ]);

    if (timerId) clearTimeout(timerId);

    if (outcome.kind === 'TIMEOUT') {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      break;
    }

    if (outcome.res.done) break;
    if (outcome.res.value && outcome.res.value.length > 0) {
      for (let i = 0; i < outcome.res.value.length; i++) {
        collected.push(outcome.res.value[i]);
      }
      if (collected.includes(ETX) && collected.length >= 6) {
        break;
      }
      if (collected.length === 1 && (collected[0] === 0x06 || collected[0] === 0x15 || collected[0] === 0x12 || collected[0] === 0x16)) {
        break;
      }
    }
  }

  return new Uint8Array(collected);
}

export async function probePrinterViaWebSerial(
  entry: PrinterCatalogEntry,
  options?: { baudRate?: number; parity?: 'none' | 'even' | 'odd' },
): Promise<SerialProbeResult> {
  const logs: string[] = [];
  const stamp = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
  const pushLog = (msg: string) => logs.push(`[${stamp()}] ${msg}`);

  const serial = getNavigatorSerial();
  if (!serial) {
    pushLog('navigator.serial no está disponible en este navegador o contexto.');
    return {
      ok: false,
      status: 'NO_SOPORTADO',
      serialAutoDetected: false,
      message:
        'Este navegador no soporta conexión USB/Serial directa (WebSerial). Abra ZENTALY POS en Google Chrome o Microsoft Edge de escritorio, o use conexión por Red IP / LAN.',
      logs,
    };
  }

  const baudRate = options?.baudRate || entry.defaultBaudRate;
  const parity = options?.parity || entry.parity;
  let port: SerialPortLike | null = null;
  let portLabel = 'Puerto USB/Serial';

  try {
    pushLog(`Solicitando selección de puerto serial para ${entry.shortName} (${baudRate} bps, ${entry.dataBits}${parity[0].toUpperCase()}${entry.stopBits})...`);
    port = await serial.requestPort();
    const info = port.getInfo?.();
    if (info && (info.usbVendorId || info.usbProductId)) {
      const vid = (info.usbVendorId || 0).toString(16).toUpperCase().padStart(4, '0');
      const pid = (info.usbProductId || 0).toString(16).toUpperCase().padStart(4, '0');
      portLabel = `USB VID:${vid} PID:${pid}`;
    }
    pushLog(`Puerto seleccionado: ${portLabel}. Abriendo comunicación...`);

    await port.open({
      baudRate,
      dataBits: entry.dataBits,
      parity,
      stopBits: entry.stopBits,
    });
    pushLog('Puerto abierto correctamente.');

    if (!port.writable || !port.readable) {
      return {
        ok: false,
        status: 'ERROR_PUERTO',
        serialAutoDetected: false,
        portLabel,
        message: 'El puerto serial se abrió pero no expone canales de lectura/escritura válidos.',
        logs,
      };
    }

    const frames = getProbeFramesForProtocol(entry.protocol);
    const allBytes: number[] = [];
    let detectedSerial: string | undefined;

    for (const f of frames) {
      pushLog(`Enviando ${f.label}: ${bytesToHex(f.bytes)}`);
      const writer = port.writable.getWriter();
      try {
        await writer.write(f.bytes);
      } finally {
        writer.releaseLock();
      }

      const reader = port.readable.getReader();
      let chunk: Uint8Array;
      try {
        chunk = await readWithTimeout(reader, 1600);
      } finally {
        reader.releaseLock();
      }

      if (chunk.length > 0) {
        pushLog(`Respuesta recibida (${chunk.length} bytes): ${bytesToHex(chunk)}`);
        for (let i = 0; i < chunk.length; i++) allBytes.push(chunk[i]);
        const maybeSerial = parseFiscalSerialFromBytes(chunk, entry.protocol);
        if (maybeSerial) {
          detectedSerial = maybeSerial;
          pushLog(`Serial fiscal detectado en la trama: ${maybeSerial}`);
        }
      } else {
        pushLog(`Sin respuesta para ${f.label} dentro del tiempo límite (1.6s).`);
      }
    }

    const combined = new Uint8Array(allBytes);
    if (combined.length > 0) {
      return {
        ok: true,
        status: 'CONECTADA',
        serialAutoDetected: Boolean(detectedSerial),
        detectedSerial,
        rawHex: bytesToHex(combined),
        rawAscii: bytesToPrintableAscii(combined),
        portLabel,
        message: detectedSerial
          ? `Impresora detectada correctamente (${combined.length} bytes). Serial fiscal obtenido automáticamente: ${detectedSerial}.`
          : entry.isFiscal
          ? `Impresora respondió por hardware (${combined.length} bytes), pero la trama no devolvió el serial fiscal en texto legible. Ingrese el serial fiscal manualmente.`
          : `Impresora térmica ${entry.shortName} (${entry.paperWidthMm}mm) conectada y respondiendo correctamente (${combined.length} bytes).`,
        logs,
      };
    }

    return {
      ok: false,
      status: 'SIN_RESPUESTA',
      serialAutoDetected: false,
      portLabel,
      message:
        'El puerto serial se abrió, pero la impresora no devolvió ningún byte. Verifique que esté encendida, con cable correcto, velocidad adecuada y sin otro spooler abierto. Revise la guía inferior.',
      logs,
    };
  } catch (err) {
    const e = err as { name?: string; message?: string };
    const name = e?.name || 'Error';
    const msg = e?.message || String(err);
    pushLog(`Excepción (${name}): ${msg}`);

    if (name === 'NotFoundError') {
      return {
        ok: false,
        status: 'CANCELADO',
        serialAutoDetected: false,
        message: 'No se seleccionó ningún puerto USB/Serial. Vuelva a intentar y elija el puerto donde está conectada la impresora.',
        logs,
      };
    }
    if (name === 'SecurityError') {
      return {
        ok: false,
        status: 'ERROR_PERMISOS',
        serialAutoDetected: false,
        message:
          'El navegador bloqueó el acceso a WebSerial por política de seguridad/iframe (SecurityError). Abra la aplicación directamente en una pestaña independiente de Chrome/Edge o use conexión por Red IP / Spooler.',
        logs,
      };
    }
    return {
      ok: false,
      status: 'ERROR_PUERTO',
      serialAutoDetected: false,
      portLabel,
      message: `No se pudo abrir o leer el puerto serial (${msg}). Confirme que ningún otro programa o spooler esté usando el puerto COM e instale el driver oficial si aplica.`,
      logs,
    };
  } finally {
    if (port) {
      try {
        await port.close();
        pushLog('Puerto serial cerrado de forma segura.');
      } catch {
        // ignore close errors
      }
    }
  }
}
