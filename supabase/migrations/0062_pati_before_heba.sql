-- The owner asked for Pati's card to come before Heba's on the team section.
-- The site orders the team by sort_order: Heba was 5 and Pati 6, so swap them.
-- Matched on the current values too, so running it twice changes nothing.
update staff set sort_order = 5 where name = 'Pati'    and sort_order = 6;
update staff set sort_order = 6 where name = 'Heba K.' and sort_order = 5;
