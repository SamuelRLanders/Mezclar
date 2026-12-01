class Player:
    def __init__(self, player_id: str, name: str, device_token: str | None = None, shared_name: str | None = None, shared_email: str | None = None,):
        self.player_id = player_id
        self.name = name
        self.ready = False
        self.hidden: bool = False
        self.is_mod: bool = False
        self.device_token = device_token
        self.shared_name = shared_name
        self.shared_email = shared_email
