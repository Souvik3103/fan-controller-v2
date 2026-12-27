import asyncio
import os

from dotenv import load_dotenv
from tapo import ApiClient


load_dotenv()


def dump_object(title, obj):
    print()
    print("=" * 60)
    print(title)
    print("=" * 60)

    print("Type:", type(obj))

    # Try common object serialization methods
    for method_name in ("model_dump", "dict", "to_dict"):
        method = getattr(obj, method_name, None)

        if callable(method):
            try:
                data = method()
                print(data)
                return
            except Exception:
                pass

    # Try __dict__
    try:
        attributes = vars(obj)

        if attributes:
            for key, value in attributes.items():
                print(f"{key}: {value}")

            return

    except Exception:
        pass

    # Inspect public attributes
    found = False

    for name in dir(obj):

        if name.startswith("_"):
            continue

        try:
            value = getattr(obj, name)

            if callable(value):
                continue

            print(f"{name}: {value}")
            found = True

        except Exception:
            pass

    if not found:
        print("Could not inspect object attributes.")


async def main():

    username = os.getenv("TAPO_USERNAME")
    password = os.getenv("TAPO_PASSWORD")
    ip = os.getenv(
        "TAPO_P110_IP",
        "192.168.1.2"
    )

    if not username or not password:

        print(
            "ERROR: TAPO_USERNAME or TAPO_PASSWORD "
            "is missing from .env"
        )

        return


    print("=" * 60)
    print("TAPO P110 READ-ONLY DIAGNOSTIC")
    print("=" * 60)

    print("IP:", ip)
    print()
    print("WARNING:")
    print("This script does NOT call device.on()")
    print("This script does NOT call device.off()")
    print()


    try:

        print("Connecting...")

        client = ApiClient(
            username,
            password
        )

        device = await client.p110(ip)

        print("Connected successfully.")


        # ====================================================
        # DEVICE INFORMATION
        # ====================================================

        info = await device.get_device_info()

        dump_object(
            "DEVICE INFORMATION",
            info
        )


        # ====================================================
        # CURRENT POWER
        # ====================================================

        try:

            power = await device.get_current_power()

            dump_object(
                "CURRENT POWER",
                power
            )

        except Exception as error:

            print()
            print(
                "Current power error:",
                error
            )


        # ====================================================
        # ENERGY USAGE
        # ====================================================

        try:

            energy = await device.get_energy_usage()

            dump_object(
                "ENERGY USAGE",
                energy
            )

        except Exception as error:

            print()
            print(
                "Energy usage error:",
                error
            )


        # ====================================================
        # DEVICE USAGE
        # ====================================================

        try:

            usage = await device.get_device_usage()

            dump_object(
                "DEVICE USAGE",
                usage
            )

        except Exception as error:

            print()
            print(
                "Device usage error:",
                error
            )


        print()
        print("=" * 60)
        print("TEST COMPLETE")
        print("=" * 60)

        print("The printer was NOT switched.")


    except Exception as error:

        print()
        print("=" * 60)
        print("ERROR")
        print("=" * 60)

        print(
            type(error).__name__
        )

        print(
            str(error)
        )


if __name__ == "__main__":

    asyncio.run(main())