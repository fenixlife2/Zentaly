# ZENTALY POS — Desktop y red local

## Arquitectura

- Un equipo se inicia en modo **Servidor**. Ejecuta la API Express y mantiene el único archivo SQLite.
- Los demás equipos se inician en modo **Cliente**. Descubren el servidor por broadcast UDP o se conectan con su nombre de red/IP.
- Los clientes abren la misma interfaz desde el servidor y usan la API LAN. No abren ni copian el archivo SQLite.
- El servidor escucha en todas las interfaces de red; el descubrimiento usa UDP 45871 y la API usa un puerto TCP libre entre 3000 y 3010.

## Primer arranque y administrador

En una instalación nueva de escritorio, ZENTALY crea una base vacía: no carga los productos, ventas, cajas, impresoras, tasas ni usuarios ficticios de demostración. Al abrir el servidor en ese mismo equipo, la pantalla solicita crear el primer administrador. La ruta de creación está limitada a conexiones locales del propio servidor; un cliente LAN no puede apropiarse de una instalación todavía sin configurar.

Las plantillas de rubros se conservan como configuración inicial, pero la empresa, los usuarios, las tasas, las cajas y los registros operativos deben configurarse con los datos reales del negocio.

## Datos y actualizaciones

La base de datos se guarda bajo el directorio de datos de usuario de Electron, fuera de la carpeta de instalación. El instalador/actualizador no debe borrar esa carpeta. No se debe compartir el archivo SQLite por una carpeta de red ni abrirlo desde los clientes.

## Compilación Windows

Requiere Node.js 22 o superior y npm:

```bash
npm install
npm run desktop:dev
npm run desktop:win
```

El instalador NSIS se genera en `release/`.

## Puesta en marcha en la LAN

1. Instalar ZENTALY POS en el equipo que permanecerá encendido y elegir **Iniciar servidor ZENTALY**.
2. En el Firewall de Windows, permitir ZENTALY POS solo en redes privadas. Si Windows no muestra el aviso o el descubrimiento/conexión no funciona, crear reglas de entrada para **UDP 45871** (descubrimiento) y **TCP 3000–3010** (API del servidor), limitadas al perfil **Privado** y, cuando sea posible, al rango IP de la LAN. No habilitar reglas para redes públicas. El instalador no configura automáticamente estas reglas.
3. Instalar y abrir ZENTALY POS en cada equipo cliente y pulsar **Buscar servidores en la LAN**.
4. Si el descubrimiento está bloqueado por el router, VLAN o firewall, introducir el nombre del equipo servidor o su IP y el puerto mostrado/configurado.
5. Iniciar sesión con un usuario de ZENTALY ya creado en el servidor.

Todos los equipos deben estar en la misma red local y poder comunicarse entre sí. El servidor debe permanecer encendido y no entrar en suspensión durante la jornada.

## Impresoras en varios equipos

La API y los trabajos de impresión TCP actuales se ejecutan en el servidor. Para esta primera versión LAN, las impresoras de red deben ser accesibles desde el equipo servidor. La impresión fiscal/USB conectada físicamente a un equipo cliente requiere una validación adicional o un agente local de impresión; no se considera verificada en esta etapa.

## Seguridad operativa

- Usar una red privada y protegida con contraseña; no publicar los puertos de ZENTALY en Internet ni redirigirlos en el router.
- La comunicación LAN inicial usa HTTP sin cifrado de transporte. Utilizar únicamente una LAN privada de confianza; no conectar clientes desde Wi-Fi público ni redes compartidas. El cifrado TLS debe quedar como requisito previo para exponer el sistema en redes no confiables.
- Permitir en el firewall únicamente el perfil de red privada.
- El descubrimiento solo anuncia identificador de servidor, nombre de equipo, IP y puerto; no transmite credenciales ni datos de la base de datos.
- Mantener copias de seguridad desde el propio servidor y comprobarlas periódicamente.
- No abrir la misma base SQLite desde varios procesos/equipos. Toda escritura debe pasar por la API del servidor.
