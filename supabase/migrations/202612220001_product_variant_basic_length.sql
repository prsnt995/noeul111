-- Basic is a selectable length. NULL remains for products sold without length options.
set local lock_timeout = '3s';
alter table app.product_variants
  drop constraint if exists product_variants_length_type_check,
  add constraint product_variants_length_type_check
    check (length_type is null or length_type in ('Short', 'Basic', 'Long'));
