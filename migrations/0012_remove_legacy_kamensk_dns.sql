-- Remove legacy Kamensk-Uralsky DNS pickup branch (пр-т Победы, д. 11А) superseded by the 3 verified branches in 0011
DELETE FROM store_locations WHERE id = 'loc_dns_kamensk';
