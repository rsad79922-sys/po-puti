# Automatic VK community profile reservation

Feature flag VK_GROUP_PROFILE_AUTO_ENABLED=1, alongside existing VK_MEMBERSHIP_ENABLED=1. Off by default.

A verified group_join creates one private profile record immediately in vk_group_profiles: UUID, HMAC member pseudonym (same existing protected ledger key), group, event timestamps, activation status. No raw VK user ID before consent, real name, contacts, generated login/password, session, advertising, bonus or active user list. No backfill or synthetic production registration. Replayed events and rejoining reuse the same UUID. An already activated and explicitly linked Mini App identity uses the same user ID; no matching by display name, phone or the separate web VK ID namespace.

On a signed Mini App launch, show Activate if a pending profile exists. After explicit current-policy and VK disclosure acceptance, create the full account with the reserved profile UUID. If user explicitly links an already existing account instead, activate the profile association to that account without creating another user. Repeat login uses the existing link. A group_leave preserves existing accounts, trips and reviews; pseudonymous intake record expires after 90 days since last event. Account erasure deletes any linked intake record. The admin displays created profiles, awaiting activation, activated separately from active user accounts. Group membership is not permission to log in, send marketing, use a user's account or award money.

Before enabling, update the group privacy notice and description; verify current key guard, backups, CI, user scopes and admin counters. Real events are not forged; test with isolated DB and synthetic verified callbacks. 

VK's official callback schema includes join_type values join, accepted, approved, request and unsure. Only actual joins (join/accepted/approved) create a profile; unapproved requests and uncertain attendance do not. https://github.com/VKCOM/vk-api-schema/blob/master/callback/objects.json
