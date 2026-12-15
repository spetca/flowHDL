"""Logical complex RAM uses one unsigned word: I high, Q low."""
def ram_storage_format(port):
    width = port.get('widthValue')
    complex_data = port.get('dataType') == 'complex'
    if type(width) is not int:
        raise ValueError('RAM component width must be an integer')
    if complex_data and not 1 <= width <= 256:
        raise ValueError('Complex RAM supports 1–256 bits per component (2–512 packed bits)')
    return width * (2 if complex_data else 1), False if complex_data else port.get('signed', False)
