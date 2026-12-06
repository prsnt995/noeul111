-- Prepared poster sections keep their intrinsic dimensions for responsive layout.
alter table app.product_detail_images add column if not exists width integer;
alter table app.product_detail_images add column if not exists height integer;

-- Both representations are updated in one transaction. Row lock serializes edits.
create or replace function app.save_product_detail_blocks(p_product_id bigint, p_blocks jsonb)
returns void language plpgsql security invoker set search_path = app, pg_temp as $$
declare
  b jsonb;
  im jsonb;
  block_id_value uuid;
  block_order integer := 0;
  image_order integer;
begin
  if jsonb_typeof(p_blocks) <> 'array' or jsonb_array_length(p_blocks) > 50 then
    raise exception 'INVALID_DETAIL_BLOCKS';
  end if;
  perform id from app.products where id = p_product_id for update;
  if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
  delete from app.product_detail_blocks where product_id = p_product_id;
  for b in select value from jsonb_array_elements(p_blocks) loop
    insert into app.product_detail_blocks
      (product_id, type, sort_order, text_ko, text_en, author, url, alt, caption_ko, caption_en)
    values
      (p_product_id, b->>'type', block_order, coalesce(b->'text'->>'ko',''), coalesce(b->'text'->>'en',''),
       coalesce(b->>'author',''), b->>'url', coalesce(b->>'alt',''), coalesce(b->'caption'->>'ko',''), coalesce(b->'caption'->>'en',''))
    returning id into block_id_value;
    if b->>'type' in ('image_grid', 'detail_poster') then
      image_order := 0;
      for im in select value from jsonb_array_elements(case when b->>'type' = 'detail_poster' then b->'sections' else b->'images' end) loop
        insert into app.product_detail_images (block_id, url, alt, caption_ko, caption_en, sort_order, width, height)
        values (block_id_value, im->>'url', coalesce(im->>'alt',''), coalesce(im->'caption'->>'ko',''), coalesce(im->'caption'->>'en',''), image_order,
          (im->>'width')::integer, (im->>'height')::integer);
        image_order := image_order + 1;
      end loop;
    end if;
    block_order := block_order + 1;
  end loop;
  update app.products set detail_blocks = p_blocks where id = p_product_id;
end;
$$;
revoke all on function app.save_product_detail_blocks(bigint, jsonb) from public;
grant execute on function app.save_product_detail_blocks(bigint, jsonb) to noeul_api, service_role;
notify pgrst, 'reload schema';
