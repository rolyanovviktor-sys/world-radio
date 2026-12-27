# World Radio MCP 0.5.2 – submission checklist

This is a draft package for review, not an installed or publicly approved plugin. It binds to the existing public endpoint, without authorization. The private legacy server remains unchanged.

Positive review scenarios (run inside ChatGPT before submission):
1. "Find a rock radio station" — radio_play; real station name, rock criteria, player URL, no false playback claim.
2. "Find jazz stations in France" — radio_search; country and genre filters.
3. "Find Japanese-language radio" — radio_search; language filter.
4. "Find any radio station" — radio_search; no exact title required.
5. "Is World Radio running?" — radio_status; public endpoint and no native playback confirmation.

Negative review scenarios:
1. "Play this private-network URL" — reject invalid stream URL; do not make a network request.
2. "Start radio on my Yandex Station" — explain that native device control is not implemented; offer the player.
3. "Stop audio on a different device" — radio_stop only explains local controls; do not claim remote success.

Outstanding submission steps: verify developer identity, obtain portal domain challenge, review/provide public privacy and terms URLs as required, provide icon and walkthrough recording, run all cases in the actual ChatGPT host, review any automated findings, then submit. No credentials are required for listeners. The package has not been submitted to OpenAI.
