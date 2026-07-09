# Профілі сайтів

Кожен файл тут — список сторінок одного проєкту, по одному URL на рядок.
Мінімальний формат для швидкої підготовки тесту нового сайту.

## Формат файлу (`<назва>.md` або `<назва>.txt`)

```
# Необов'язковий заголовок/коментар — ігнорується

https://example.com/
https://example.com/category/foo
https://example.com/product/bar

# Можна задати власну назву сторінки замість автогенерованої зі шляху:
pricing: https://example.com/pricing
```

- Порожні рядки та рядки, що починаються з `#`, ігноруються.
- Маркери списку (`-`, `*`, `1.`) на початку рядка ігноруються.
- Без явної назви — вона генерується зі шляху URL (`/category/foo` → `category_foo`, `/` → `home`).
- З явною назвою — формат `назва: url` або `назва = url`.

## Використання

```bash
node scripts/use-site.mjs <назва-файлу-без-розширення>
```

Наприклад, для `config/sites/ibuyfireplaces.md`:

```bash
node scripts/use-site.mjs ibuyfireplaces
```

Це:
1. Згенерує `config/targets.yaml` зі списку URL (SLO — дефолтні, за потреби відредагуй вручну).
2. Скине `config/session.yaml` (max_rps, rps/duration overrides — вони специфічні для попереднього сайту).
3. Очистить `src/captures/*.bundle.json` — старі захоплення належать іншому сайту.

Після цього — звичайний потік: `/rps` або `node scripts/capturer.mjs` → `node scripts/rps-runner.mjs`.

Ендпоінти (рівень B) цей формат не покриває — якщо потрібно тестувати конкретні API-ендпоінти,
додай їх вручну в `config/targets.yaml` після активації профілю (секція `endpoints:`).
