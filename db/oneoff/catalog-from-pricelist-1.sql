-- Шаг 1 из 2. Каталог из прайс-листа вместо демо-товаров. Выполнить в Supabase → SQL Editor.
-- 1) Каждой позиции загруженного прайса — товар каталога: тот же товар, если в справочнике уже есть
--    такое же название, иначе новый товар с названием из прайса (код 'price:<название>').
-- 2) Демо-товары скрываются из каталога (не удаляются: на них ссылаются демо-заказы).
set search_path = public;

-- Новые товары для позиций прайса без пары в справочнике.
insert into products (tenant_id, guid_1c, name, unit, group_name, weight_net)
select i.tenant_id, 'price:' || i.name_norm, i.name, i.unit,
       initcap(split_part(i.name, ' ', 1)),
       (substring(lower(i.name) from '(\d+(?:[.,]\d+)?)\s*(?:гр|г)(?![а-я])'))::text::numeric / 1000
from price_items i
where i.active and i.product_id is null
  and not exists (select 1 from products p where p.tenant_id = i.tenant_id and p.active
                  and p.guid_1c not like 'demo-%' and lower(p.name) = lower(i.name))
on conflict (tenant_id, guid_1c) do update set active = true, name = excluded.name;

-- Связать позиции прайса с товарами (по точному названию или по коду 'price:').
update price_items i set product_id = p.id
from products p
where i.active and i.product_id is null and p.tenant_id = i.tenant_id and p.active
  and (p.guid_1c = 'price:' || i.name_norm or (p.guid_1c not like 'demo-%' and lower(p.name) = lower(i.name)));

-- Демо-товары — из каталога и корзин.
delete from cart_items where product_id in (select id from products where guid_1c like 'demo-%');
update products set active = false where guid_1c like 'demo-%';

select count(*) filter (where product_id is not null) as "позиций прайса в каталоге",
       count(*) filter (where product_id is null)     as "без товара (проверить)"
from price_items where active;
