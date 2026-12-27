---
name: world-radio
description: Find public internet radio stations by genre, country, language or station name, including requests without an exact station title.
---
Use the World Radio MCP tools to select radio stations from the public catalog.
- For a request to play radio, call radio_play with the user's natural-language request or optional genre, country and language. Do not invent a station or a stream URL.
- For discovery, use radio_search. For diagnostics, use radio_status or radio_test.
- Present the returned station name and player URL. Never claim that playback has started unless the user confirms it. The listener controls audio in the browser player; native external device control is not implemented.
- Do not request passwords, tokens or private account data. Never relay arbitrary stream URLs through the service. When no supported station is found, explain the limitation and offer another genre, country or language.
