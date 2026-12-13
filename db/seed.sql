-- Seed two tenants so you can SEE tenant isolation work.
-- RLS needs app.tenant_id set before inserting, so we set it per block.

insert into tenants (id, name, brand_color, sms_number) values
  ('acme-health', 'Acme Health Benefits', '#2563eb', '+13035550100'),
  ('blue-river',  'Blue River Employers', '#059669', '+13035550200');

select set_config('app.tenant_id', 'acme-health', false);

insert into plans (id, tenant_id, name, benefits) values
('acme-ppo', 'acme-health', 'Acme PPO Gold', '{
  "deductible": 500,
  "family_deductible": 1000,
  "copays_after_deductible": false,
  "allowed": {"urgent_care": 180, "er": 2200, "telehealth": 79, "primary_care": 150, "nurse_line": 0},
  "copays": {"urgent_care": 40, "er": 250, "telehealth": 0, "primary_care": 20, "nurse_line": 0},
  "notes": {"er": "ER copay is waived if you are admitted.", "telehealth": "24/7 video visits, including pediatrics."}
}'),
('acme-hdhp', 'acme-health', 'Acme HDHP Saver', '{
  "deductible": 3000,
  "family_deductible": 6000,
  "copays_after_deductible": true,
  "allowed": {"urgent_care": 180, "er": 2200, "telehealth": 79, "primary_care": 150, "nurse_line": 0},
  "copays": {"urgent_care": 120, "er": 800, "telehealth": 45, "primary_care": 60, "nurse_line": 0},
  "notes": {"er": "Costs apply after deductible.", "telehealth": "Video visits 7am-10pm."}
}');

insert into providers (tenant_id, name, kind, phone, open_24h, in_network_plan_ids) values
('acme-health', 'Acme 24/7 Nurse Line',          'nurse_line', '1-800-555-0100', true,  '{acme-ppo,acme-hdhp}'),
('acme-health', 'CareNow Telehealth',            'telehealth', '1-800-555-0101', true,  '{acme-ppo,acme-hdhp}'),
('acme-health', 'Boulder Kids Urgent Care',      'urgent_care','303-555-0102',   false, '{acme-ppo}'),
('acme-health', 'Front Range Urgent Care',       'urgent_care','303-555-0103',   false, '{acme-ppo,acme-hdhp}'),
('acme-health', 'Childrens Hospital ER',         'er',         '303-555-0104',   true,  '{acme-ppo,acme-hdhp}');

select set_config('app.tenant_id', 'blue-river', false);

insert into plans (id, tenant_id, name, benefits) values
('blue-basic', 'blue-river', 'Blue River Basic', '{
  "deductible": 1500,
  "family_deductible": 3000,
  "copays_after_deductible": false,
  "allowed": {"urgent_care": 180, "er": 2200, "telehealth": 79, "primary_care": 150, "nurse_line": 0},
  "copays": {"urgent_care": 75, "er": 400, "telehealth": 15, "primary_care": 35, "nurse_line": 0},
  "notes": {}
}');

insert into providers (tenant_id, name, kind, phone, open_24h, in_network_plan_ids) values
('blue-river', 'Blue River Nurse Line', 'nurse_line', '1-800-555-0200', true, '{blue-basic}');
