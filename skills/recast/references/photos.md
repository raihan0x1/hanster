# Finding Photos

Use the project's own photos first, then an image generator if there is one, then openly licensed photos. Search plain subject words, never the user's brand or details.

```sh
curl -s "https://api.openverse.org/v1/images/?q=barber+haircut&license=cc0,pdm,by&page_size=20"
```

Openverse limits requests per day. When it refuses, use Wikimedia Commons with a generic client name:

```sh
curl -s -A "photo-search/1.0" "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=20&gsrsearch=barber+haircut+filetype:bitmap&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=1600"
```

- Check `LicenseShortName`. Prefer CC0, public domain, and CC BY. CC BY-SA also binds your edited version.
- Look at each photo at full size. Keep few, with one crop and one colour treatment.
- Save them locally with title, author, source, and licence in a credits file. Credit CC BY photos on the page, and call them stand-ins in the hand-off.
- A stranger's photo never carries an invented name.
- Stop after two searches. Never leave a grey box or fake a photo with gradients.

*License: see [`LICENSE`](../../../LICENSE) and [`NOTICE.md`](../../../NOTICE.md).*
