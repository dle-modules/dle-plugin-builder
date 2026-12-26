# dle-plugin-builder

Сборщик проверяет XML-манифест плагина DataLife Engine и создаёт XML или ZIP для штатного менеджера плагинов DLE 22.0. Проверено на Windows и Linux с Node.js 22 и 24. Совместимость с macOS не проверялась.

[Изменения](https://github.com/dle-modules/dle-plugin-builder/blob/master/CHANGELOG.md) · [Лицензия MIT](LICENSE) · [Сообщить об ошибке](https://github.com/dle-modules/dle-plugin-builder/issues)

## Установка

В каталоге проекта с `package.json` установите готовый пакет из GitHub Releases. Для нового проекта сначала выполните `pnpm init`.

```sh
pnpm add -D https://github.com/dle-modules/dle-plugin-builder/releases/download/v0.1.0/dle-plugin-builder-0.1.0.tgz
```

Также можно [скачать архив и контрольную сумму](https://github.com/dle-modules/dle-plugin-builder/releases/tag/v0.1.0) и выполнить `pnpm add -D ./dle-plugin-builder-0.1.0.tgz`. Для установки зависимостей нужен доступ к реестру или заполненный кеш pnpm. После установки сеть и TypeScript для сборки плагина не нужны.

## Быстрый старт

Храните манифест и файлы для сайта в отдельном каталоге `plugin`. Сборщик создаст `dist` при первой сборке.

```text
my-plugin/
├── package.json
├── dle.config.mjs
└── plugin/
    └── photo.xml
```

Создайте `plugin/photo.xml` с минимальным манифестом для проверки сборки.

```xml
<dleplugin>
  <name>Фото</name>
  <version>1.0</version>
  <description>Альбом</description>
</dleplugin>
```

В `dle.config.mjs` укажите каталог исходников. По умолчанию сборщик создаёт ZIP.

```js
export default { input: "plugin" }
```

Из корня проекта выполните

```sh
pnpm exec dle validate
pnpm exec dle build
```

Результат — `dist/photo.zip` с единственным файлом `photo.xml` в корне. Для сборки отдельного XML добавьте `format: "xml"` в конфигурацию. Чтобы добавить стили, положите файл в `plugin/assets/photo.css` и задайте `files: ["assets/**/*.css"]` в режиме ZIP.

### Готовые примеры

- [XML](https://github.com/dle-modules/dle-plugin-builder/tree/v0.1.0/examples/xml) копирует photo.xml в dist без изменения байтов.
- [ZIP с ресурсами](https://github.com/dle-modules/dle-plugin-builder/tree/v0.1.0/examples/zip) собирает dist/photo.zip с photo.xml и assets/photo.css.
- [Преобразование XML](https://github.com/dle-modules/dle-plugin-builder/tree/v0.1.0/examples/transform) заменяет имя на "Фотографии" в XML внутри dist/photo.zip.

## Команды

Обе команды принимают `--config путь/dle.config.mjs` относительно текущего каталога и `--strict` для блокировки при предупреждениях. Доступны `dle --help` и `dle --version`. Код выхода 0 означает успех, 1 - ошибку проекта или блокировку в строгом режиме, 2 - ошибку вызова, загрузки, ввода-вывода или внутренний сбой. validate ничего не записывает.

## dle.config.mjs

```js
export default {
  input: "plugin",
  output: "dist",
  manifest: "plugin.xml",
  filename: "release.zip",
  format: "zip",
  files: ["engine/**/*.php", "templates/{THEME}/style.css"],
  exclude: ["engine/tmp/**"],
  transformManifest(xml, { metadata, files }) {
    return xml.replace("{file_count}", String(files.length))
  }
}
```

Все поля необязательны. input и output отсчитываются от каталога конфигурации (по умолчанию "." и "dist"). Задайте manifest относительно input при отсутствии единственного XML в корне. Имя результата по умолчанию образуется из имени манифеста и расширения формата. filename задаёт только имя результата. В ZIP манифест всегда первый под исходным именем. Для format "xml" оставьте files пустым.

files и exclude по умолчанию пусты. Используйте /, точные пути, *, ** и ? с учётом регистра. Скрытые имена, включая корневой XML, указывайте явно. Шаблоны, список files в контексте и имена записей ZIP используют Unicode NFC. Исходные файлы читаются по фактическим именам. Каждое правило files должно выбрать ресурс после исключений. Сохраняется первое вхождение, внутри правила порядок по байтам UTF-8 после NFC. Ссылки, выход из input, непереносимые имена, запятые, корневой .htaccess и второй корневой XML запрещены. Каталоги VCS, node_modules и output исключаются. output не может совпадать с input или содержать его.

Конфигурация и transformManifest - доверенный код без изоляции. Функция вызывается один раз после выбора ресурсов, получает исходный текст, абсолютные baseDir, input, output, manifest, массив files без XML и metadata с name, version, dleversion, versioncompare, icon. Верните строку или Promise со строкой. Экранируйте вставки, избегайте записи файлов и случайных значений. XML должен быть в UTF-8 без DTD, с корнем dleplugin. Без функции сохраняются исходные байты.

### Совместимость с DLE 22.0

В корневом versioncompare укажите greater, less, ==, &gt;= или &lt;= без крайних пробелов. В XML экранируйте знак меньше как `&lt;`. У операций движок удаляет крайние пробелы оператора.

Для file name и icon используйте пути, которые DLE сохраняет при установке. В каталогах допустимы латинские буквы, цифры, дефис и подчёркивание. В имени файла дополнительно разрешены точки. Не ставьте два дефиса или две точки подряд. Расширения указывайте в нижнем регистре. Эти требования относятся к ссылкам в манифесте. В путях ресурсов ZIP можно использовать кириллицу и {THEME}.

Код выхода 2 сопровождается категорией ошибки. ARGS относится к аргументам, CONFIG_LOAD и CONFIG_SYNTAX - к загрузке конфигурации, IO - к файловой системе, INTERNAL - к внутреннему сбою.

## ESM API

```js
import { validate, build } from "dle-plugin-builder"
import config from "./dle.config.mjs"
const options = { baseDir: process.cwd(), strict: false }
const result = await validate(config, options)
if (result.ok) {
  const output = await build(config, options)
  if (output.ok) console.log(output.path, output.size, output.sha256)
}
```

Параметры options необязательны, показаны значения по умолчанию. build самостоятельно выполняет проверку. Каждый вызов возвращает ok, fileCount, operationCount (null при невозможности подсчёта) и diagnostics с level (error или warning), code и message. Ошибки файловой системы и внутренние сбои отклоняют Promise. Результат проверяется в памяти и на диске до замены. Размер указан в байтах. Для больших архивов учитывайте расход памяти на все исходники и ZIP.

Проверяется структура метаданных и операций по [ТЗ](https://github.com/dle-modules/dle-plugin-builder/blob/v0.1.0/DLE-PLUGIN-BUILDER-SPEC.md). PHP и SQL не исполняются. Применимость изменений, зависимости и работу плагина проверяйте на отдельном стенде.

## Разработка

Для разработки самого сборщика используйте pnpm 11.1.2 и Node.js 22.13+ из ветки 22 или Node.js 24. В клонированном репозитории выполните `pnpm install --frozen-lockfile`. Команда `pnpm pack` скомпилирует код и соберёт установочный архив.

`pnpm run build` компилирует TypeScript. `pnpm test` компилирует пакет и выполняет автономные A01-A11 с локальной установкой из архива. Приёмка миграции описана в [протоколе](https://github.com/dle-modules/dle-plugin-builder/blob/v0.1.0/tasks/acceptance.md).

## Ручной выпуск

Перед выпуском проверьте версию в `package.json`. Запустите тесты локально на Windows и Linux с Node.js 22 и 24. В каждом окружении выполните из корня репозитория

```sh
pnpm install --frozen-lockfile
pnpm test
```

Для дополнительной проверки установки без готового lock-файла выполните `pnpm run test:package` с переменной окружения `DLE_TEST_ONLINE=1`. Этот режим использует `pnpm add -D` в пустом проекте и требует доступа к реестру.

Чтобы сохранить именно проверенный архив для ручного выпуска, задайте `DLE_PACK_DIR` с путём к существующему каталогу. Например, в PowerShell

```powershell
$env:DLE_PACK_DIR = $PWD.Path
try {
  pnpm run test:package
} finally {
  Remove-Item Env:DLE_PACK_DIR
}
```

После успешного теста возьмите `dle-plugin-builder-<версия>.tgz` из указанного каталога. Публикацию выполняет владелец вручную.
