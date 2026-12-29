# Отдельный обычный вход на сайте через VK ID (черновик, off)

Не относится к администраторскому wall OAuth, токену сообщества или подписанному
запуску VK Mini App. Обычный web OAuth 2.1, отдельный callback и
отдельный namespace идентичности vkid_web, без автоматического совпадения
по имени, почте либо числовому ID из другого приложения (MAX, Telegram, VK Mini App).

## Требуемая конфигурация владельца

1. Сначала проверить уже существующее Web-приложение VK ID **54973446** с
   правом public client Authorization Code + PKCE: https://id.vk.com/business/go.
   Не создавать дубль приложения, если это приложение поддерживает нужный
   пользовательский scope и дополнительный callback.
2. Если в существующем кабинете VK можно добавлять несколько доверенных URL,
   **добавить** точный HTTPS URI https://vputipoputka.ru/vkid-web/callback
   к уже разрешённым адресам. Не удалять и не заменять admin callback
   /api/bots/vk/oauth/callback. Убедиться, что nginx направляет /vkid-web/
   к тому же Node-серверу и не журналирует параметры callback. Если кабинет
   допускает лишь один callback либо не даёт нужного scope, оставить вход off
   и согласовать дальнейшие действия владельцем.
3. Только после фактической проверки настроить VKID_WEB_AUTH_ENABLED=true,
   VKID_WEB_CLIENT_ID=54973446, VKID_WEB_ALLOW_SHARED_CLIENT=true,
   VKID_WEB_REDIRECT_URI (точно PUBLIC_ORIGIN + /vkid-web/callback).
   Флаг reuse по умолчанию off и разрешает только конкретный существующий
   Web client_id 54973446, а не произвольное совпадение с админ OAuth.
   ID 54885524 (Mini App) и VK_MINIAPP_ID всегда запрещены.
   Чистый отдельный VK ID client тоже допустим, но новый app не требуется без
   установленной причины. Ошибка 1051 для wall сама по себе не доказывает
   наличие или отсутствие vkid.personal_info. Реальных прав этим PR не проверяли.
   Данная реализация public PKCE client не требует client_secret по Web SDK.
   Если VK требует другой тип клиента или service token, держать выключенной
   и сверить официальный протокол; не использовать ключ админ OAuth.
4. Подтвердить scope vkid.personal_info. Почта, телефон, wall, сообщения,
   публикации не запрашиваются. Внешние токены не сохраняются. Если VK выдаст дополнительные scope (включая wall), пользовательский обмен отклоняется.
5. Проверить правовую достаточность отдельного текста о цели обработки VK ID,
   отзыв/удаление и реальные условия/модерацию VK; выполнить live тесты.

## Безопасность

- При off или неполной конфигурации кнопка скрыта, пути /vkid-web/ возвращают 404. При использовании 54973446 обязательна отдельная явная настройка reuse.
- Начало top-level browser redirect выдаёт криптографически случайные state,
  PKCE S256 (исходный code_verifier остаётся только в памяти сервера).
  Отдельная одноразовая cookie HttpOnly/Secure/SameSite=Lax с TTL 5 минут,
  Path=/vkid-web/, связывает браузер и flow; неизвестный state/device_id,
  дубликаты query, просроченный/replayed callback отклоняются.
- Обмен code/device_id/verifier выполняется только сервером через фиксированные
  HTTPS endpoints официального VK ID; проверяется echoed state, scope,
  token_type, срок и точное совпадение подтверждённого user_id в token и user_info.
  Никакой токен/данные имени/почты/телефона не записываются в БД или браузер.
- На callback не создаётся аккаунт и не выдаётся сессия; одноразовая clean URL
  стадия finish даёт явный выбор создания/привязки/входа. Перед созданием
  требуются актуальная версия глобальной политики и отдельная версия
  vkid-web-auth-v1; для привязки — отдельное подтверждение и текущая сессия
  (или проверенный пароль уже существующего профиля). Привязка с авторизованного
  старта дополнительно проверяет, что пользователь не сменился к моменту POST.
  Привязки других провайдеров не объединяются автоматически и не меняются.
- Обычная PWA HttpOnly session выдаётся только после успешной транзакции.
  Браузер получает nonsecret cookie marker; реальный token не в localStorage.
  Регулярный вход, MAX, Telegram, Android, деньги/бонусы не меняются.
- In-memory flow restart теряет только эффект незаконченной авторизации,
  fail closed; нет необходимости хранить code, verifier, token на диске.
- На этапе тестов конфигурация — исключительно вымышленная; VK API не вызывался.

## Первичные официальные источники

- https://id.vk.com/about/business/go/docs/ru/vkid/latest/vk-id/connection/realization
- https://github.com/VKCOM/vkid-web-sdk/blob/master/src/auth/auth.ts —
  authorize, PKCE verifier, device_id, state/token exchange, userInfo.
- https://github.com/VKCOM/vkid-web-sdk/blob/master/src/auth/types.ts —
  тип TokenResult (state, user_id, scope, expires_in, token_type),
  UserInfoResult.user.user_id.
- https://github.com/VKCOM/vk-php-sdk/blob/master/src/VK/OAuth/User/User.php —
  фиксированные id.vk.com/authorize, /oauth2/auth, /oauth2/user_info.
- https://github.com/VKCOM/vk-php-sdk/blob/master/src/VK/OAuth/User/DTO/AuthorizeUrlParams.php —
  S256, default scope vkid.personal_info. Для raw verifier и echoed state
  используем подтверждённый Web SDK, не преобразовываем verifier второй раз.

OAuth RFC6749 §3.1.2.2 допускает несколько зарегистрированных redirect URI, если сервер это поддерживает: https://www.rfc-editor.org/rfc/rfc6749.html#section-3.1.2.2. Официальный SDK VK задаёт scope и redirect URI отдельно на каждый запрос, но конкретные возможности кабинета 54973446 пока не подтверждены.

Портал документации в текущей среде не открылся; реализация основана на
проверенных официальных исходниках VK SDK, протокол в тестах синтетический.
Перед включением требуются тесты с реальным VK ID приложением, мобильными
браузерами и рабочим reverse proxy (callback query в access log недопустима).

Локальные тесты: tests/vkid-web-oauth.mjs — HTTP harness с подставным VK,
проверяющий точный запрос, PKCE/state/device_id, replay, отдельное согласие,
неавтоматическую привязку. tests/browser-vkid-web-oauth.mjs — Chromium
с синтетической страницей VK ID и реальными first-party cookies, проверка
привязки текущей сессии, кнопки on/off и отсутствия кнопки в MAX.
Живой VK и WebKit не проверялись.
