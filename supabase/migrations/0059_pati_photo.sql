-- Pati's card on the team section showed a "P" placeholder: photo_url was
-- null in the database, although her portrait has been in the site's own
-- files all along (html/Pics/Team/Pati.jpeg). The owner asked for it back.
-- Same relative form as everyone else's photo_url.
update staff
   set photo_url = './html/Pics/Team/Pati.jpeg'
 where name = 'Pati'
   and photo_url is null;
